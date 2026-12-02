import { config } from './config.js';
import { ninja } from './ninjaClient.js';
import { zendesk } from './zendeskClient.js';
import { buildAssetData, indexLoggedOnByDevice, isMobile, userEmail } from './mapper.js';

let running = false;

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

export async function runSync() {
  if (running) {
    console.log('[sync] ciclo anterior ainda rodando, pulando este tick.');
    return;
  }
  running = true;
  const startedAt = Date.now();
  console.log(`[sync] iniciando ${new Date().toISOString()}${config.sync.dryRun ? ' (DRY_RUN)' : ''}`);

  try {
    // Relido a cada ciclo: campos novos criados na Zendesk passam a ser usados sem reiniciar.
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
    const devices = classes.length ? devicesRaw.filter((d) => classes.includes(d.nodeClass)) : devicesRaw;
    const loggedOn = indexLoggedOnByDevice(loggedRows);

    console.log(`[sync] Ninja: ${devices.length} dispositivos | Zendesk: ${existing.size} ativos ja vindos do Ninja.`);

    let created = 0, updated = 0, unchanged = 0, failed = 0;

    for (const device of devices) {
      try {
        const data = buildAssetData(device, {
          orgMap,
          locationMap,
          loggedOn,
          ninjaBaseUrl: config.ninja.baseUrl,
        });

        // Resolve IDs da Zendesk (usuario, organizacao, local) quando houver correspondencia.
        const email = userEmail(data._userName, config.zendesk.userEmailDomain);
        data.user_id = await zendesk.findUserIdByEmail(email).catch(() => null);
        data.organization_id = await zendesk.findOrgIdByName(data._orgName);
        data.location_id = zendesk.findLocationIdByName(data._locationName);
        delete data._userName;
        delete data._orgName;
        delete data._locationName;

        const current = existing.get(data.external_id);
        const typeId =
          current?.asset_type_id ||
          (isMobile(device) && zendesk.mobileAssetType ? zendesk.mobileAssetType.id : zendesk.assetType.id);
        const payload = zendesk.buildPayload(typeId, data);

        if (current) {
          const changes = diff(current, payload);
          if (!Object.keys(changes).length) {
            unchanged++;
            continue;
          }
          if (config.sync.dryRun) console.log(`[dry-run] PATCH ${data.name}`, JSON.stringify(changes));
          else await zendesk.updateAsset(current.id, changes);
          updated++;
        } else {
          payload.asset_type_id = typeId;
          payload.status_id = zendesk.statusOnCreate.id;
          if (config.sync.dryRun) console.log(`[dry-run] POST ${data.name}`, JSON.stringify(payload));
          else await zendesk.createAsset(payload);
          created++;
        }
      } catch (err) {
        failed++;
        console.error(`[sync] falha no device ${device.id} (${device.systemName}): ${err.message}`);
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
