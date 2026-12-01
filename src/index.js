import cron from 'node-cron';
import { config } from './config.js';
import { runSync } from './sync.js';

const runOnce = process.argv.includes('--once');

if (runOnce) {
  // Modo manual: roda uma vez e encerra (util para testar com npm run sync:once).
  runSync().then(() => process.exit(0));
} else {
  console.log(`[boot] middleware NinjaOne -> Zendesk ITAM`);
  console.log(`[boot] instancia Ninja: ${config.ninja.instance} | objeto Zendesk: ${config.zendesk.assetObjectKey}`);
  console.log(`[boot] agendamento: ${config.sync.cron}`);

  if (!cron.validate(config.sync.cron)) {
    throw new Error(`SYNC_CRON invalido: ${config.sync.cron}`);
  }

  cron.schedule(config.sync.cron, runSync);

  if (config.sync.runOnStart) {
    runSync();
  }
}
