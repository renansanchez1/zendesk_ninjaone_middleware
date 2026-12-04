import 'dotenv/config';

function required(name) {
  const value = process.env[name];
  if (!value || !value.trim()) {
    throw new Error(`Variavel de ambiente obrigatoria ausente: ${name}`);
  }
  return value.trim();
}

function optional(name, fallback = '') {
  const value = process.env[name];
  return value && value.trim() ? value.trim() : fallback;
}

function list(name) {
  return optional(name)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export const config = {
  ninja: {
    // Instancia regional (us2, app, eu, ca, oc...). Base: https://{instance}.ninjarmm.com
    instance: optional('NINJA_INSTANCE', 'us2'),
    get baseUrl() {
      return `https://${this.instance}.ninjarmm.com`;
    },
    clientId: required('NINJA_CLIENT_ID'),
    clientSecret: required('NINJA_CLIENT_SECRET'),
    scope: optional('NINJA_SCOPE', 'monitoring'),
    // Opcional: sincroniza so estas classes (ex.: WINDOWS_WORKSTATION,MAC,WINDOWS_SERVER). Vazio = todas.
    nodeClasses: list('NINJA_NODE_CLASSES'),
  },
  zendesk: {
    subdomain: required('ZENDESK_SUBDOMAIN'),
    // Autenticacao OAuth (client credentials) — preferida.
    clientId: optional('ZENDESK_CLIENT_ID'),
    clientSecret: optional('ZENDESK_CLIENT_SECRET'),
    oauthScope: optional('ZENDESK_OAUTH_SCOPE', 'read write'),
    // Alternativa: token de API (email/token). Usado so se OAuth nao estiver configurado.
    email: optional('ZENDESK_EMAIL'),
    apiToken: optional('ZENDESK_API_TOKEN'),
    get baseUrl() {
      return `https://${this.subdomain}.zendesk.com`;
    },
    // Tipo de ativo (nome ou ID) usado para computadores/servidores.
    assetType: optional('ZENDESK_ASSET_TYPE', 'Hardware'),
    // Tipo de ativo (nome ou ID) para celulares/tablets gerenciados pelo Ninja.
    mobileAssetType: optional('ZENDESK_MOBILE_ASSET_TYPE', ''),
    // Tipo (nome ou ID) para perifericos sem tipo proprio (ex.: Periferico). Vazio = tipo principal.
    peripheralAssetType: optional('ZENDESK_PERIPHERAL_ASSET_TYPE', ''),
    // Status (nome ou ID) aplicado so na CRIACAO do ativo. Depois o status fica com o time de TI.
    statusOnCreate: optional('ZENDESK_STATUS_ON_CREATE', ''),
    // Se o Ninja mostra o usuario como DOMINIO\joao, monta joao@<dominio> para achar o usuario na Zendesk.
    userEmailDomain: optional('ZENDESK_USER_EMAIL_DOMAIN', ''),
  },
  sync: {
    cron: optional('SYNC_CRON', '*/15 * * * *'),
    pageSize: Number(optional('PAGE_SIZE', '1000')) || 1000,
    runOnStart: optional('RUN_ON_START', 'true') === 'true',
    // Sincroniza os perifericos (monitor, headset...) vinculados aos PCs no ITAM do Ninja.
    peripherals: optional('SYNC_PERIPHERALS', 'true') === 'true',
    // Numero de patrimonio gravado no Ninja (campo personalizado) por funcao do dispositivo.
    patrimonio: optional('PATRIMONIO', 'true') === 'true',
    // "Nome do campo" no Ninja (o que a API usa), nao o rotulo. Na Zendesk a chave e num_patrimonio.
    patrimonioField: optional('PATRIMONIO_FIELD', 'numpatrimonio'),
    // Funcao no Ninja = prefixo, separados por virgula.
    patrimonioPrefixes: optional('PATRIMONIO_PREFIXES', 'Monitor=MON,Keyboard=TEC,Headset=HEA'),
    patrimonioDigits: Number(optional('PATRIMONIO_DIGITS', '3')) || 3,
    // true = so loga o que faria, sem gravar na Zendesk nem no Ninja.
    dryRun: optional('DRY_RUN', 'false') === 'true',
  },
};

const z = config.zendesk;
if (!(z.clientId && z.clientSecret) && !(z.email && z.apiToken)) {
  throw new Error(
    'Configure a autenticacao da Zendesk: ZENDESK_CLIENT_ID + ZENDESK_CLIENT_SECRET (OAuth) ou ZENDESK_EMAIL + ZENDESK_API_TOKEN.'
  );
}
