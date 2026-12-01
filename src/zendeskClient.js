import { config } from './config.js';

/**
 * Cliente da API da Zendesk para objetos personalizados (gestao de ativos / ITAM).
 * Faz upsert por external_id: procura o registro pelo external_id e cria ou atualiza.
 */
class ZendeskClient {
  constructor() {
    this.objectKey = config.zendesk.assetObjectKey;
    const creds = Buffer.from(
      `${config.zendesk.email}/token:${config.zendesk.apiToken}`
    ).toString('base64');
    this.authHeader = `Basic ${creds}`;
  }

  async request(path, { method = 'GET', body } = {}) {
    const res = await fetch(`${config.zendesk.baseUrl}${path}`, {
      method,
      headers: {
        Authorization: this.authHeader,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: body ? JSON.stringify(body) : undefined,
    });

    if (res.status === 429) {
      // Rate limit: respeita o Retry-After e tenta de novo uma vez.
      const wait = Number(res.headers.get('retry-after') || 10) * 1000;
      await new Promise((r) => setTimeout(r, wait));
      return this.request(path, { method, body });
    }

    if (!res.ok) {
      throw new Error(`Zendesk ${method} ${path} falhou (${res.status}): ${await res.text()}`);
    }
    if (res.status === 204) return null;
    return res.json();
  }

  async findByExternalId(externalId) {
    const path = `/api/v2/custom_objects/${this.objectKey}/records?external_ids=${encodeURIComponent(externalId)}`;
    const data = await this.request(path);
    return data?.custom_object_records?.[0] || null;
  }

  async createRecord(record) {
    const path = `/api/v2/custom_objects/${this.objectKey}/records`;
    return this.request(path, { method: 'POST', body: { custom_object_record: record } });
  }

  async updateRecord(id, record) {
    const path = `/api/v2/custom_objects/${this.objectKey}/records/${id}`;
    return this.request(path, { method: 'PATCH', body: { custom_object_record: record } });
  }

  /**
   * Cria ou atualiza o ativo pelo external_id.
   * Retorna 'created' ou 'updated' para log.
   */
  async upsertAsset(record) {
    const existing = await this.findByExternalId(record.external_id);
    if (existing) {
      await this.updateRecord(existing.id, record);
      return 'updated';
    }
    await this.createRecord(record);
    return 'created';
  }
}

export const zendesk = new ZendeskClient();
