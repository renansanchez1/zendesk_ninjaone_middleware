import cron from 'node-cron';
import { config } from './config.js';
import { runSync } from './sync.js';

process.on('unhandledRejection', (err) => console.error('[erro] promessa nao tratada:', err));

if (process.argv.includes('--once')) {
  // Modo manual: roda uma vez e encerra (npm run sync:once).
  runSync().then(() => process.exit(0));
} else {
  if (!cron.validate(config.sync.cron)) {
    throw new Error(`SYNC_CRON invalido: ${config.sync.cron}`);
  }
  console.log('[boot] middleware NinjaOne -> Zendesk ITAM');
  console.log(`[boot] Ninja: ${config.ninja.baseUrl} | Zendesk: ${config.zendesk.baseUrl}`);
  console.log(`[boot] agendamento: ${config.sync.cron}${config.sync.dryRun ? ' | DRY_RUN ligado' : ''}`);

  cron.schedule(config.sync.cron, runSync);
  if (config.sync.runOnStart) runSync();
}
