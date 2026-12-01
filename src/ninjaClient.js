import { config } from './config.js';

/**
 * Cliente da API publica do NinjaOne (v2).
 * - Autenticacao OAuth2 client_credentials, com cache do token (expira em ~1h).
 * - Paginacao por cursor "after" nos endpoints de lista (devices-detailed).
 * - Paginacao por cursor nos endpoints de "queries" (software, logged-on-users).
 */
class NinjaClient {
  constructor() {
    this.token = null;
    this.tokenExpiresAt = 0; // epoch ms
  }

  async getToken() {
    // Reusa o token enquanto faltar mais de 60s para expirar.
    if (this.token && Date.now() < this.tokenExpiresAt - 60_000) {
      return this.token;
    }

    const body = new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: config.ninja.clientId,
      client_secret: config.ninja.clientSecret,
      scope: config.ninja.scope,
    });

    const res = await fetch(`${config.ninja.baseUrl}/ws/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    });

    if (!res.ok) {
      const text = await res.text();
      throw new Error(`NinjaOne auth falhou (${res.status}): ${text}`);
    }

    const data = await res.json();
    this.token = data.access_token;
    // expires_in vem em segundos (tipicamente 3600).
    this.tokenExpiresAt = Date.now() + (data.expires_in ?? 3600) * 1000;
    return this.token;
  }

  async request(path, params = {}) {
    const token = await this.getToken();
    const url = new URL(`${config.ninja.baseUrl}${path}`);
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== null) url.searchParams.set(key, value);
    }

    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
    });

    if (res.status === 401) {
      // Token pode ter expirado antes da hora; força renovacao uma vez.
      this.token = null;
      const retryToken = await this.getToken();
      const retry = await fetch(url, {
        headers: { Authorization: `Bearer ${retryToken}`, Accept: 'application/json' },
      });
      if (!retry.ok) throw new Error(`NinjaOne ${path} falhou (${retry.status}): ${await retry.text()}`);
      return retry.json();
    }

    if (!res.ok) {
      throw new Error(`NinjaOne ${path} falhou (${res.status}): ${await res.text()}`);
    }
    return res.json();
  }

  /**
   * Lista todos os dispositivos com detalhe (status, SO, hardware, ultimo usuario).
   * Pagina com o cursor "after" = id do ultimo device da pagina anterior.
   */
  async getAllDevicesDetailed() {
    const pageSize = config.sync.pageSize;
    const all = [];
    let after = 0;

    while (true) {
      const page = await this.request('/v2/devices-detailed', { pageSize, after });
      if (!Array.isArray(page) || page.length === 0) break;
      all.push(...page);
      after = page[page.length - 1].id;
      if (page.length < pageSize) break;
    }
    return all;
  }

  /**
   * Mapa id -> nome das organizacoes, para traduzir organizationId do device.
   */
  async getOrganizationsMap() {
    const orgs = await this.request('/v2/organizations', { pageSize: config.sync.pageSize });
    const map = new Map();
    for (const org of orgs || []) map.set(org.id, org.name);
    return map;
  }

  /**
   * Percorre um endpoint de "queries" paginado por cursor.
   * A resposta tem o formato { cursor: { name, offset, count, expires }, results: [...] }.
   */
  async queryAll(path) {
    const pageSize = config.sync.pageSize;
    const results = [];
    let cursor;

    while (true) {
      const params = { pageSize };
      if (cursor) params.cursor = cursor;
      const page = await this.request(path, params);
      const batch = page.results || [];
      results.push(...batch);

      const next = page.cursor?.name;
      // Para quando nao ha proximo cursor ou a pagina veio menor que o pageSize.
      if (!next || batch.length < pageSize) break;
      cursor = next;
    }
    return results;
  }

  getSoftwareInventory() {
    return this.queryAll('/v2/queries/software');
  }

  getLoggedOnUsers() {
    return this.queryAll('/v2/queries/logged-on-users');
  }
}

export const ninja = new NinjaClient();
