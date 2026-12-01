import 'dotenv/config';

function required(name) {
  const value = process.env[name];
  if (!value || !value.trim()) {
    throw new Error(`Variavel de ambiente obrigatoria ausente: ${name}`);
  }
  return value.trim();
}

export const config = {
  ninja: {
    instance: process.env.NINJA_INSTANCE?.trim() || 'us2',
    get baseUrl() {
      return `https://${this.instance}.ninjarmm.com`;
    },
    clientId: required('NINJA_CLIENT_ID'),
    clientSecret: required('NINJA_CLIENT_SECRET'),
    scope: process.env.NINJA_SCOPE?.trim() || 'monitoring',
  },
  zendesk: {
    subdomain: required('ZENDESK_SUBDOMAIN'),
    email: required('ZENDESK_EMAIL'),
    apiToken: required('ZENDESK_API_TOKEN'),
    assetObjectKey: process.env.ZENDESK_ASSET_OBJECT_KEY?.trim() || 'asset',
    get baseUrl() {
      return `https://${this.subdomain}.zendesk.com`;
    },
  },
  sync: {
    cron: process.env.SYNC_CRON?.trim() || '*/5 * * * *',
    pageSize: Number(process.env.PAGE_SIZE) || 1000,
    runOnStart: (process.env.RUN_ON_START?.trim() || 'true') === 'true',
  },
};
