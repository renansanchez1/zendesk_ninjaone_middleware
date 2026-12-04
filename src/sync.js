import { config } from './config.js';
import { ninja } from './ninjaClient.js';
import { zendesk } from './zendeskClient.js';
import { buildAssetData, indexLoggedOnByDevice, isMobile, userEmail } from './mapper.js';
import { assignPatrimonio } from './patrimonio.js';
import { buildPeripheralLists, buildParentMap, buildPeripheralData, isJunkPeripheral, isUnmanaged, readItamFields } from './peripherals.js';

let running = false;
let loggedSample = false;

const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** Devolve so o que mudou em relacao ao ativo atual (evita PATCH desnecessario). */
function diff(existing, payload) {
  const out = {};
  for (const [k, v] of Object.entries(payload)) {
    if (k === 'custom_field_values') continue;
    if (!same(existing[k], v)) out[k] = v;
  }
  const cur = existing.custom_field_values || {};
  const changed = {};
  for (const [k, v] of Object.entries(payload.custom_field_values || {})) {
    if (!same(cur[k], v)) changed[k] = v;
  }
  if (Object.keys(changed).length) out.custom_field_values = changed;
  return out;
}

/** Carrega perifericos + vinculos. Falhas aqui nao derrubam a sync dos PCs. */
async function loadPeripheralContext(devices) {
  const empty = { parentOf: new Map() };
  if (!config.sync.peripherals) return empty;
  try {
    const byId = new Map(devices.map((d) => [d.id, d]));
    const relations = await ninja.getAssetRelationships(devices.filter(isUnmanaged).map((d) => d.id));
    if (!loggedSample) {
      loggedSample = true;
      console.log(`[debug] exemplo de relacao do Ninja: ${JSON.stringify(relations[0] ?? null).slice(0, 800)}`);
      const sample = devices.find(isUnmanaged);
      console.log(`[debug] exemplo de periferico do Ninja: ${JSON.stringify(sample ?? null).slice(0, 800)}`);
    }
    const parentOf = buildParentMap(relations, byId);
    console.log(`[sync] perifericos: ${relations.length} relacoes no Ninja, ${parentOf.size} vinculados a um PC.`);
    return { parentOf };
  } catch (err) {
    console.warn(`[sync] relacoes de ativos indisponiveis (${err.message}); perifericos sem vinculo.`);
    return empty;
  }
}

export async function runSync() {
  if (running) {
    console.log('[sync] ciclo anterior ainda rodando, pulando este tick.');
    return;
  }
  running = true;
  const startedAt = Date.now();
  console.log(`[sync] iniciando ${new Date().toISOString()}${config.sync.dryRun ? ' (DRY_RUN)' : ''}`);

  try {
    // Relido a cada ciclo: campos/tipos novos criados na Zendesk passam a ser usados sem reiniciar.
    await zendesk.loadMetadata();

    const [devicesRaw, orgMap, locationMap, loggedRows, existing] = await Promise.all([
      ninja.getAllDevicesDetailed(),
      ninja.getOrganizationsMap(),
      ninja.getLocationsMap().catch(() => new Map()),
      ninja.getLoggedOnUsers().catch((e) => {
        console.warn(`[sync] logged-on-users indisponivel: ${e.message}`);
        return [];
      }),
      zendesk.getNinjaAssetsByExternalId(),
    ]);

    const classes = config.ninja.nodeClasses;
    const filtered = classes.length
      ? devicesRaw.filter((d) => classes.includes(d.nodeClass) || isUnmanaged(d))
      : devicesRaw;

    // Perifericos com nome tecnico do Windows (HID\..., ACPI\...) sao ruido: ficam de fora.
    const junk = filtered.filter((d) => isUnmanaged(d) && isJunkPeripheral(d));
    const devices = filtered.filter((d) => !junk.includes(d));
    if (junk.length) console.log(`[sync] ignorando ${junk.length} perifericos com nome tecnico (HID\\, ACPI\\...).`);

    const managed = devices.filter((d) => !isUnmanaged(d));
    const peripherals = config.sync.peripherals ? devices.filter(isUnmanaged) : [];
    const { parentOf } = await loadPeripheralContext(devices);
    const roles = await ninja.getRolesMap().catch((e) => {
      console.warn(`[sync] funcoes de dispositivo indisponiveis: ${e.message}`);
      return new Map();
    });

    // Numero de patrimonio (MON-001, TEC-001, HEA-001...) gravado no campo do Ninja.
    const cfCache = new Map(); // deviceId -> campos personalizados do Ninja
    const patrimonio = await assignPatrimonio(devices, roles, cfCache).catch((e) => {
      console.error(`[patrimonio] erro: ${e.message}`);
      return new Map();
    });
    const byId = new Map(devices.map((d) => [d.id, d]));
    const loggedOn = indexLoggedOnByDevice(loggedRows);

    console.log(
      `[sync] Ninja: ${managed.length} dispositivos + ${peripherals.length} perifericos | Zendesk: ${existing.size} ativos ja vindos do Ninja.`
    );

    let created = 0, updated = 0, unchanged = 0, failed = 0;
    const resolved = new Map(); // deviceId -> { user_id, organization_id, location_id }
    const zendeskIdByDevice = new Map(); // deviceId -> id do ativo na Zendesk
    // Lista de perifericos de cada PC, ja com numero de patrimonio (campo "perifericos" do PC).
    const peripheralLists = buildPeripheralLists(parentOf, byId, roles, patrimonio);

    const upsertOnce = async (typeId, data, deviceId, strict) => {
      const current = existing.get(data.external_id);
      const payload = await zendesk.buildPayload(current?.asset_type_id || typeId, data, { strict });
      if (current) {
        zendeskIdByDevice.set(deviceId, current.id);
        const changes = diff(current, payload);
        if (!Object.keys(changes).length) return unchanged++;
        if (config.sync.dryRun) console.log(`[dry-run] PATCH ${data.name}`, JSON.stringify(changes));
        else await zendesk.updateAsset(current.id, changes);
        return updated++;
      }
      payload.asset_type_id = typeId;
      payload.status_id = zendesk.statusOnCreate.id;
      if (config.sync.dryRun) console.log(`[dry-run] POST ${data.name}`, JSON.stringify(payload));
      else {
        const res = await zendesk.createAsset(payload);
        if (res?.asset?.id) zendeskIdByDevice.set(deviceId, res.asset.id);
      }
      return created++;
    };

    // Se a Zendesk recusar algum campo global neste tipo, reenvia so com os campos do tipo.
    const upsert = async (typeId, data, deviceId) => {
      try {
        return await upsertOnce(typeId, data, deviceId, false);
      } catch (err) {
        if (err.status !== 400 && err.status !== 422) throw err;
        console.warn(`[zendesk] ${data.name}: campos recusados (${err.message.slice(0, 200)}); reenviando so com os campos do tipo.`);
        return upsertOnce(typeId, data, deviceId, true);
      }
    };

    // 1) PCs, notebooks, servidores, celulares
    for (const device of managed) {
      try {
        const data = buildAssetData(device, { orgMap, locationMap, loggedOn, ninjaBaseUrl: config.ninja.baseUrl });

        const email = userEmail(data._userName, config.zendesk.userEmailDomain);
        data.user_id = await zendesk.findUserIdByEmail(email).catch(() => null);
        data.organization_id = await zendesk.findOrgIdByName(data._orgName);
        data.location_id = zendesk.findLocationIdByName(data._locationName);
        delete data._userName;
        delete data._orgName;
        delete data._locationName;
        data.num_patrimonio = patrimonio.get(device.id) || null;
        data.perifericos = peripheralLists.get(device.id) || null;
        resolved.set(device.id, {
          user_id: data.user_id,
          organization_id: data.organization_id,
          location_id: data.location_id,
        });

        const typeId = isMobile(device) && zendesk.mobileAssetType ? zendesk.mobileAssetType.id : zendesk.assetType.id;
        await upsert(typeId, data, device.id);
      } catch (err) {
        failed++;
        console.error(`[sync] falha no device ${device.id} (${device.systemName}): ${err.message}`);
      }
    }

    // 2) Perifericos (monitor, headset, dock...) herdando usuario/organizacao/local do PC
    for (const device of peripherals) {
      try {
        const link = parentOf.get(device.id);
        const parent = link ? byId.get(link.parentId) : null;
        const roleName = roles.get(device.nodeRoleId) || null;
        if (!cfCache.has(device.id)) {
          cfCache.set(device.id, await ninja.getDeviceCustomFields(device.id).catch(() => null));
        }
        const itam = readItamFields(cfCache.get(device.id));

        const data = buildPeripheralData(device, {
          roleName,
          parent,
          parentResolved: parent ? resolved.get(parent.id) : null,
          parentZendeskId: parent ? zendeskIdByDevice.get(parent.id) : null,
          itam,
          ninjaBaseUrl: config.ninja.baseUrl,
        });
        data.num_patrimonio = patrimonio.get(device.id) || null;
        if (!data.organization_id) {
          data.organization_id = await zendesk.findOrgIdByName(orgMap.get(device.organizationId));
        }
        if (!data.location_id) data.location_id = zendesk.findLocationIdByName(locationMap.get(device.locationId));

        await upsert(zendesk.typeForRole(roleName).id, data, device.id);
      } catch (err) {
        failed++;
        console.error(`[sync] falha no periferico ${device.id} (${device.displayName}): ${err.message}`);
      }
    }

    const secs = ((Date.now() - startedAt) / 1000).toFixed(1);
    console.log(
      `[sync] concluido em ${secs}s — criados: ${created}, atualizados: ${updated}, sem mudanca: ${unchanged}, falhas: ${failed}.`
    );
  } catch (err) {
    console.error(`[sync] erro geral: ${err.message}`);
  } finally {
    running = false;
  }
}
