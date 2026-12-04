import { config } from './config.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Cliente da API publica do NinjaOne (v2).
 * - OAuth2 client_credentials em /ws/oauth/token, token cacheado (~1h).
 * - Lista de devices paginada por "after" (id do ultimo device).
 * - Endpoints /v2/queries/* paginados por "cursor".
 */
class NinjaClient {
  constructor() {
    this.token = null;
    this.tokenExpiresAt = 0;
  }

  async getToken(force = false) {
    if (!force && this.token && Date.now() < this.tokenExpiresAt - 60_000) {
      return this.token;
    }

    const res = await fetch(`${config.ninja.baseUrl}/ws/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'client_credentials',
        client_id: config.ninja.clientId,
        client_secret: config.ninja.clientSecret,
        scope: config.ninja.scope,
      }),
    });

    if (!res.ok) {
      throw new Error(
        `NinjaOne auth falhou (${res.status}): ${await res.text()} — confira NINJA_INSTANCE, client id/secret e se o app tem grant "Client Credentials" + scope "Monitoring".`
      );
    }

    const data = await res.json();
    this.token = data.access_token;
    this.tokenExpiresAt = Date.now() + (data.expires_in ?? 3600) * 1000;
    return this.token;
  }

  async request(path, params = {}, attempt = 0, { method = 'GET', body } = {}) {
    const url = new URL(`${config.ninja.baseUrl}${path}`);
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== null && value !== '') url.searchParams.set(key, value);
    }

    const token = await this.getToken();
    const res = await fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });

    if (res.status === 401) this.token = null; // forca renovar o token na nova tentativa
    if ((res.status === 401 || res.status === 429 || res.status >= 500) && attempt < 3) {
      await sleep(res.status === 429 ? 5000 * (attempt + 1) : 1000);
      return this.request(path, params, attempt + 1, { method, body });
    }
    if (!res.ok) {
      const err = new Error(`NinjaOne ${method} ${path} falhou (${res.status}): ${await res.text()}`);
      err.status = res.status;
      throw err;
    }
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  }

  /** Grava campos personalizados do dispositivo. Exige escopo "management". */
  updateDeviceCustomFields(deviceId, fields) {
    return this.request(`/v2/device/${deviceId}/custom-fields`, {}, 0, { method: 'PATCH', body: fields });
  }

  /** Todos os devices com detalhe (SO, hardware, volumes, ultimo usuario...). */
  async getAllDevicesDetailed() {
    const pageSize = config.sync.pageSize;
    const all = [];
    let after;

    while (true) {
      const page = await this.request('/v2/devices-detailed', { pageSize, after });
      if (!Array.isArray(page) || page.length === 0) break;
      all.push(...page);
      if (page.length < pageSize) break;
      after = page[page.length - 1].id;
    }
    return all;
  }

  /** Lista simples paginada por "after" (organizacoes, locais). */
  async listAll(path) {
    const pageSize = config.sync.pageSize;
    const all = [];
    let after;
    while (true) {
      const page = await this.request(path, { pageSize, after });
      if (!Array.isArray(page) || page.length === 0) break;
      all.push(...page);
      if (page.length < pageSize) break;
      after = page[page.length - 1].id;
    }
    return all;
  }

  async getOrganizationsMap() {
    const orgs = await this.listAll('/v2/organizations');
    return new Map(orgs.map((o) => [o.id, o.name]));
  }

  async getLocationsMap() {
    const locs = await this.listAll('/v2/locations');
    return new Map(locs.map((l) => [l.id, l.name]));
  }

  /** Endpoints /v2/queries/* -> { cursor: { name }, results: [...] } */
  async queryAll(path) {
    const pageSize = config.sync.pageSize;
    const results = [];
    let cursor;

    while (true) {
      const page = await this.request(path, { pageSize, cursor });
      const batch = page?.results || [];
      results.push(...batch);
      const next = page?.cursor?.name;
      if (!next || batch.length === 0 || batch.length < pageSize) break;
      cursor = next;
    }
    return results;
  }

  getLoggedOnUsers() {
    return this.queryAll('/v2/queries/logged-on-users');
  }

  /** Funcoes (roles) de dispositivo: id -> nome (ex.: "Monitor", "Headset"). */
  async getRolesMap() {
    const roles = await this.request('/v2/roles');
    const list = Array.isArray(roles) ? roles : roles?.roles || roles?.results || [];
    return new Map(list.map((r) => [r.id, r.name]));
  }

  /**
   * Relacoes de ativos do ITAM (ex.: monitor "Part of" PC).
   * GET /v2/itam/asset-relationship/relations (todas). Se nao estiver disponivel,
   * busca por dispositivo: /v2/itam/asset-relationship/{entityType}/{id}/relations.
   */
  async getAssetRelationships(deviceIds = []) {
    const toList = (data) =>
      Array.isArray(data)
        ? data
        : data?.results || data?.relationships || data?.relations || Object.values(data || {}).find(Array.isArray) || [];
    try {
      return toList(await this.request('/v2/itam/asset-relationship/relations'));
    } catch (err) {
      if (!deviceIds.length) throw err;
      console.warn(`[ninja] lista geral de relacoes falhou (${err.status}); buscando por dispositivo.`);
    }
    const all = [];
    for (const id of deviceIds) {
      for (const entityType of ['NODE', 'DEVICE']) {
        try {
          const rows = toList(await this.request(`/v2/itam/asset-relationship/${entityType}/${id}/relations`));
          // garante que o dispositivo consultado aparece na relacao
          all.push(...rows.map((r) => ({ __entityId: id, ...r })));
          break;
        } catch (err) {
          if (err.status !== 404 && err.status !== 400) throw err;
        }
      }
    }
    return all;
  }

  /** Campos do dispositivo (inclui campos de ativo do ITAM, ex.: itamAssetSerialNumber). */
  getDeviceCustomFields(deviceId) {
    return this.request(`/v2/device/${deviceId}/custom-fields`);
  }
}

export const ninja = new NinjaClient();
