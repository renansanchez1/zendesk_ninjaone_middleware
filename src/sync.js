import { ninja } from './ninjaClient.js';
import { zendesk } from './zendeskClient.js';
import {
  buildAssetRecord,
  groupSoftwareByDevice,
  indexUsersByDevice,
} from './mapper.js';

let running = false;

export async function runSync() {
  // Evita sobreposicao se um ciclo demorar mais que o intervalo do cron.
  if (running) {
    console.log('[sync] ciclo anterior ainda rodando, pulando este tick.');
    return;
  }
  running = true;
  const startedAt = Date.now();
  console.log(`[sync] iniciando ${new Date().toISOString()}`);

  try {
    // 1. Puxa tudo do Ninja em paralelo.
    const [devices, orgMap, software, users] = await Promise.all([
      ninja.getAllDevicesDetailed(),
      ninja.getOrganizationsMap(),
      ninja.getSoftwareInventory(),
      ninja.getLoggedOnUsers(),
    ]);

    const softwareByDevice = groupSoftwareByDevice(software);
    const userByDevice = indexUsersByDevice(users);

    console.log(
      `[sync] Ninja: ${devices.length} dispositivos, ${software.length} itens de software, ${users.length} usuarios logados.`
    );

    // 2. Faz upsert de cada dispositivo na Zendesk.
    let created = 0;
    let updated = 0;
    let failed = 0;

    for (const device of devices) {
      try {
        const record = buildAssetRecord(device, { orgMap, softwareByDevice, userByDevice });
        const result = await zendesk.upsertAsset(record);
        if (result === 'created') created++;
        else updated++;
      } catch (err) {
        failed++;
        console.error(`[sync] falha no device ${device.id} (${device.systemName}): ${err.message}`);
      }
    }

    const secs = ((Date.now() - startedAt) / 1000).toFixed(1);
    console.log(
      `[sync] concluido em ${secs}s — criados: ${created}, atualizados: ${updated}, falhas: ${failed}.`
    );
  } catch (err) {
    console.error(`[sync] erro geral: ${err.message}`);
  } finally {
    running = false;
  }
}
