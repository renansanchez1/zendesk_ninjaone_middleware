import { config } from './config.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const norm = (s) =>
  String(s ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .trim()
    .toLowerCase();

const ITAM = '/api/v2/it_asset_management';
// Campos numericos em GB: em campo de texto vao como "16 GB".
const GB_KEYS = new Set(['storage_capacity', 'free_storage', 'ram_total']);

// Campos "padrao" do ativo (vao na raiz do JSON). O resto vai em custom_field_values.
export const STANDARD_KEYS = new Set([
  'name', 'asset_tag', 'asset_type_id', 'status_id', 'location_id', 'organization_id',
  'user_id', 'manufacturer', 'model', 'serial_number', 'purchase_date', 'purchase_cost',
  'vendor', 'warranty_expiration', 'notes', 'external_id',
]);

/**
 * Cliente da gestao de ativos (ITAM) nativa da Zendesk.
 * Docs: https://developer.zendesk.com/api-reference/it-asset-management/assets/
 */
class ZendeskClient {
  constructor() {
    const z = config.zendesk;
    this.useOAuth = Boolean(z.clientId && z.clientSecret);
    this.basicAuth = this.useOAuth
      ? null
      : `Basic ${Buffer.from(`${z.email}/token:${z.apiToken}`).toString('base64')}`;
    this.token = null;
    this.tokenExpiresAt = 0;
    this.fieldsByType = new Map(); // asset_type_id -> Map(key -> field)
    this.userCache = new Map(); // email -> { id, at }
    this.orgCache = new Map(); // nome -> { id, at }
    this.warned = new Set();
  }

  warnOnce(key, msg) {
    if (this.warned.has(key)) return;
    this.warned.add(key);
    console.warn(msg);
  }

  /** OAuth client credentials: POST /oauth/tokens, token cacheado e renovado. */
  async getAuthHeader() {
    if (!this.useOAuth) return this.basicAuth;
    if (this.token && Date.now() < this.tokenExpiresAt - 60_000) return `Bearer ${this.token}`;
    // Chamadas simultaneas compartilham o mesmo pedido de token.
    this.tokenPromise ??= this.fetchToken().finally(() => (this.tokenPromise = null));
    await this.tokenPromise;
    return `Bearer ${this.token}`;
  }

  async fetchToken() {
    const z = config.zendesk;
    const res = await fetch(`${z.baseUrl}/oauth/tokens`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        grant_type: 'client_credentials',
        client_id: z.clientId,
        client_secret: z.clientSecret,
        scope: z.oauthScope,
      }),
    });
    if (!res.ok) {
      throw new Error(
        `Zendesk OAuth falhou (${res.status}): ${await res.text()} — confira ZENDESK_CLIENT_ID (o "Identificador" do cliente), o segredo e se o cliente e do tipo Confidencial.`
      );
    }
    const data = await res.json();
    this.token = data.access_token;
    // Se a Zendesk nao informar validade, renova a cada 1h por seguranca.
    this.tokenExpiresAt = Date.now() + (Number(data.expires_in) || 3600) * 1000;
  }

  async request(path, { method = 'GET', body } = {}, attempt = 0) {
    const url = path.startsWith('http') ? path : `${config.zendesk.baseUrl}${path}`;
    const res = await fetch(url, {
      method,
      headers: {
        Authorization: await this.getAuthHeader(),
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: body ? JSON.stringify(body) : undefined,
    });

    if (res.status === 401 && this.useOAuth && attempt < 1) {
      this.token = null; // token expirou/revogado: pega outro e tenta de novo
      return this.request(path, { method, body }, attempt + 1);
    }
    if ((res.status === 429 || res.status >= 500) && attempt < 5) {
      const wait = Number(res.headers.get('retry-after') || 5 * (attempt + 1)) * 1000;
      await sleep(wait);
      return this.request(path, { method, body }, attempt + 1);
    }
    if (!res.ok) {
      const err = new Error(`Zendesk ${method} ${path} falhou (${res.status}): ${await res.text()}`);
      err.status = res.status;
      throw err;
    }
    if (res.status === 204) return null;
    return res.json();
  }

  /**
   * Lista endpoints ITAM. Nem todos aceitam page[size] (asset_types da 400),
   * entao a 1a chamada vai sem parametro de pagina e seguimos o "proximo"
   * que a resposta trouxer: links.next (cursor) ou next_page (offset).
   */
  async listAll(path, key) {
    const out = [];
    const seen = new Set();
    let next = path;
    while (next && !seen.has(next)) {
      seen.add(next);
      const data = await this.request(next);
      const items = data?.[key] ?? Object.values(data || {}).find(Array.isArray) ?? [];
      out.push(...items);
      if (data?.meta?.has_more && data?.links?.next) next = data.links.next;
      else if (data?.next_page) next = data.next_page;
      else next = null;
    }
    return out;
  }

  // ---------- Metadados (tipos, status, campos, locais) ----------

  async loadMetadata() {
    const [types, statuses, locations] = await Promise.all([
      this.listAll(`${ITAM}/asset_types`, 'asset_types'),
      this.listAll(`${ITAM}/statuses`, 'statuses'),
      this.listAll(`${ITAM}/locations`, 'locations').catch(() => []),
    ]);

    const findType = (wanted) => {
      if (!wanted) return null;
      const w = norm(wanted);
      return types.find((t) => t.id === wanted || norm(t.name) === w || norm(t.raw_name) === w) || null;
    };

    this.assetType = findType(config.zendesk.assetType);
    if (!this.assetType) {
      throw new Error(
        `Tipo de ativo "${config.zendesk.assetType}" nao encontrado. Tipos disponiveis: ${types
          .map((t) => `${t.name} (${t.id})`)
          .join(', ')}`
      );
    }
    this.mobileAssetType = findType(config.zendesk.mobileAssetType);

    // Status usado so na criacao.
    const wantedStatus = config.zendesk.statusOnCreate;
    const preferred = ['em uso', 'in use', 'implantado', 'deployed', 'ativo', 'active'];
    this.statusOnCreate =
      (wantedStatus && statuses.find((s) => s.id === wantedStatus || norm(s.name) === norm(wantedStatus))) ||
      statuses.find((s) => preferred.includes(norm(s.name))) ||
      statuses[0];
    if (!this.statusOnCreate) throw new Error('Nenhum status de ativo encontrado na Zendesk.');

    this.locationsByName = new Map(locations.map((l) => [norm(l.name), l.id]));

    this.types = types;
    this.typesById = new Map(types.map((t) => [t.id, t]));
    this.findType = findType;
    this.fieldsByType = new Map();
    this.allFields = null;
    this.peripheralType = findType(config.zendesk.peripheralAssetType);

    for (const t of [this.assetType, this.mobileAssetType].filter(Boolean)) {
      const merged = await this.ensureFields(t.id);
      console.log(`[zendesk] campos disponiveis em ${t.name}: ${[...merged.keys()].join(', ')}`);
    }
    console.log(
      `[zendesk] tipo: ${this.assetType.name}${this.mobileAssetType ? ` | moveis: ${this.mobileAssetType.name}` : ''} | status na criacao: ${this.statusOnCreate.name} | locais: ${locations.length}`
    );
  }

  /**
   * Campos de um tipo de ativo, somando os dos tipos "pai"
   * (ex.: campos globais do tipo raiz + Hardware + Monitor).
   */
  async ensureFields(typeId, { strict = false } = {}) {
    const cacheKey = strict ? `${typeId}:strict` : typeId;
    if (this.fieldsByType.has(cacheKey)) return this.fieldsByType.get(cacheKey);

    const merged = new Map();
    // Campos "Todos" (asset_type_ids: all) nao vem na lista do tipo: pega a lista geral.
    if (!strict) {
      this.allFields ??= await this.listAll(`${ITAM}/fields`, 'fields').catch((e) => {
        console.warn(`[zendesk] lista geral de campos indisponivel: ${e.message}`);
        return [];
      });
      for (const f of this.allFields) if (f.active !== false && f.key) merged.set(f.key, f);
    }
    const chain = [];
    for (let cur = this.typesById.get(typeId); cur && !chain.includes(cur.id); cur = this.typesById.get(cur.parent_id)) {
      chain.push(cur.id);
    }
    for (const id of chain.reverse()) {
      const fields = await this.listAll(`${ITAM}/asset_types/${id}/fields`, 'fields').catch(() => []);
      for (const f of fields) if (f.active !== false && f.key) merged.set(f.key, f);
    }
    this.fieldsByType.set(cacheKey, merged);
    return merged;
  }

  /**
   * Tipo de ativo para um periferico, pelo nome da funcao no Ninja.
   * Procura um tipo com o mesmo nome (ou traducao); senao usa
   * ZENDESK_PERIPHERAL_ASSET_TYPE; senao o tipo principal.
   */
  typeForRole(roleName) {
    const aliases = {
      monitor: ['Monitor', 'Monitores'],
      keyboard: ['Teclado', 'Keyboard'],
      mouse: ['Mouse'],
      headset: ['Headset', 'Fone de ouvido', 'Fone'],
      webcam: ['Webcam', 'Câmera', 'Camera'],
      'docking station': ['Dock', 'Docking Station', 'Docking'],
    };
    const key = norm(roleName);
    for (const candidate of [roleName, ...(aliases[key] || [])]) {
      const t = candidate && this.findType(candidate);
      if (t) return t;
    }
    return this.peripheralType || this.assetType;
  }

  /** Converte o valor para o formato que o tipo do campo espera. */
  coerce(field, value) {
    if (value === null || value === undefined || value === '') return undefined;
    const type = field.type;
    const options = field.custom_field_options || field.options || [];

    // Vinculo com outro ativo: campo lookup recebe o ID do ativo; campo texto recebe o nome.
    if (value && typeof value === 'object' && 'linkId' in value) {
      if (type === 'lookup') return value.linkId || undefined;
      if (type === 'multi_lookup') return value.linkId ? [value.linkId] : undefined;
      return value.linkText || undefined;
    }

    if (type === 'checkbox') return Boolean(value);
    if (type === 'integer') {
      const n = Math.round(Number(value));
      return Number.isFinite(n) ? n : undefined;
    }
    if (type === 'decimal') {
      const n = Number(value);
      return Number.isFinite(n) ? Math.round(n * 100) / 100 : undefined;
    }
    if (type === 'date') return String(value).slice(0, 10);
    if (type === 'dropdown' || type === 'tagger' || type === 'multiselect') {
      const candidates = typeof value === 'boolean' ? (value ? ['yes', 'sim', 'true'] : ['no', 'nao', 'false']) : [value];
      for (const c of candidates) {
        const opt = options.find((o) => norm(o.value) === norm(c) || norm(o.name) === norm(c) || norm(o.raw_name) === norm(c));
        if (opt) return type === 'multiselect' ? [opt.value] : opt.value;
      }
      this.warnOnce(`opt:${field.key}:${value}`, `[zendesk] campo "${field.key}": valor "${value}" nao existe nas opcoes do dropdown; ignorado.`);
      return undefined;
    }
    if (typeof value === 'boolean') return value ? 'Sim' : 'Não';
    if (typeof value === 'number' && GB_KEYS.has(field.key)) return `${value} GB`;
    return String(value);
  }

  /**
   * Monta o payload final: separa campos padrao x personalizados, descarta chaves
   * que nao existem no tipo de ativo e converte os tipos.
   */
  async buildPayload(assetTypeId, data, { strict = false } = {}) {
    const fields = await this.ensureFields(assetTypeId, { strict });
    const asset = {};
    const custom = {};

    for (const [key, value] of Object.entries(data)) {
      if (value === null || value === undefined || value === '') continue;
      if (STANDARD_KEYS.has(key)) {
        asset[key] = value;
        continue;
      }
      const field = fields.get(key);
      if (!field) {
        this.warnOnce(`missing:${assetTypeId}:${key}`, `[zendesk] campo "${key}" nao existe no tipo de ativo; ignorado (crie-o se quiser esse dado).`);
        continue;
      }
      const v = this.coerce(field, value);
      if (v !== undefined) custom[key] = v;
    }
    if (Object.keys(custom).length) asset.custom_field_values = custom;
    return asset;
  }

  // ---------- Usuarios / organizacoes / locais ----------

  async findUserIdByEmail(email) {
    if (!email) return null;
    const key = email.toLowerCase();
    const hit = this.userCache.get(key);
    if (hit && Date.now() - hit.at < 3_600_000) return hit.id;
    const data = await this.request(`/api/v2/users/search?query=${encodeURIComponent(`email:${key}`)}`);
    const user = (data?.users || []).find((u) => u.email?.toLowerCase() === key);
    const id = user?.id ?? null;
    this.userCache.set(key, { id, at: Date.now() });
    return id;
  }

  async findOrgIdByName(name) {
    if (!name) return null;
    const key = norm(name);
    const hit = this.orgCache.get(key);
    if (hit && Date.now() - hit.at < 3_600_000) return hit.id;
    let id = null;
    try {
      const data = await this.request(`/api/v2/organizations/search?name=${encodeURIComponent(name)}`);
      id = (data?.organizations || []).find((o) => norm(o.name) === key)?.id ?? null;
    } catch {
      id = null;
    }
    this.orgCache.set(key, { id, at: Date.now() });
    return id;
  }

  findLocationIdByName(name) {
    return name ? this.locationsByName?.get(norm(name)) ?? null : null;
  }

  // ---------- Ativos ----------

  /** Mapa external_id -> asset de todos os ativos que vieram do Ninja. */
  async getNinjaAssetsByExternalId() {
    const assets = await this.listAll(`${ITAM}/assets`, 'assets');
    const map = new Map();
    for (const a of assets) if (a.external_id?.startsWith('ninja-')) map.set(a.external_id, a);
    return map;
  }

  createAsset(asset) {
    return this.request(`${ITAM}/assets`, { method: 'POST', body: { asset } });
  }

  updateAsset(id, asset) {
    return this.request(`${ITAM}/assets/${id}`, { method: 'PATCH', body: { asset } });
  }
}

export const zendesk = new ZendeskClient();
