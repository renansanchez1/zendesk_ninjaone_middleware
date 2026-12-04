/**
 * Numero de patrimonio por tipo de equipamento, gravado no campo personalizado
 * do NinjaOne (padrao: num_patrimonio).
 *   Monitor  -> MON-001, MON-002, ...
 *   Keyboard -> TEC-001, ...
 *   Headset  -> HEA-001, ...
 *
 * - So preenche quem esta VAZIO; valor ja existente nunca e alterado.
 * - O proximo numero e sempre o maior ja usado daquele prefixo + 1.
 * - Ordem: id do Ninja (o equipamento cadastrado antes recebe o numero menor).
 * Depois a sync le esse campo e envia para o num_patrimonio da Zendesk.
 */
import { config } from './config.js';
import { ninja } from './ninjaClient.js';

const norm = (s) =>
  String(s ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .trim()
    .toLowerCase();

export function parsePrefixes(spec) {
  const map = new Map();
  for (const part of String(spec || '').split(',')) {
    const [role, prefix] = part.split('=').map((s) => s?.trim());
    if (role && prefix) map.set(norm(role), prefix.toUpperCase());
  }
  return map;
}

/**
 * cfCache: Map(deviceId -> campos personalizados do Ninja), reaproveitado pela sync.
 * Devolve Map(deviceId -> numero de patrimonio) de todos os equipamentos numerados.
 */
export async function assignPatrimonio(devices, roles, cfCache) {
  const result = new Map();
  if (!config.sync.patrimonio) return result;

  const field = config.sync.patrimonioField;
  const digits = config.sync.patrimonioDigits;
  const prefixes = parsePrefixes(config.sync.patrimonioPrefixes);

  const candidates = devices
    .map((d) => ({ d, prefix: prefixes.get(norm(roles.get(d.nodeRoleId))) }))
    .filter((x) => x.prefix)
    .sort((a, b) => a.d.id - b.d.id);
  if (!candidates.length) return result;

  for (const { d } of candidates) {
    if (!cfCache.has(d.id)) cfCache.set(d.id, await ninja.getDeviceCustomFields(d.id).catch(() => null));
  }

  // Maior numero ja usado por prefixo
  const maxByPrefix = new Map();
  const pending = [];
  for (const { d, prefix } of candidates) {
    const current = String(cfCache.get(d.id)?.[field] ?? '').trim();
    if (current) {
      result.set(d.id, current);
      const m = current.match(/^([A-Z]+)-(\d+)$/i);
      if (m && m[1].toUpperCase() === prefix) {
        maxByPrefix.set(prefix, Math.max(maxByPrefix.get(prefix) || 0, Number(m[2])));
      }
    } else {
      pending.push({ d, prefix });
    }
  }

  let assigned = 0;
  for (const { d, prefix } of pending) {
    const next = (maxByPrefix.get(prefix) || 0) + 1;
    const value = `${prefix}-${String(next).padStart(digits, '0')}`;
    const label = d.displayName || d.systemName || `device ${d.id}`;
    try {
      if (config.sync.dryRun) console.log(`[patrimonio][dry-run] ${label} -> ${value}`);
      else {
        await ninja.updateDeviceCustomFields(d.id, { [field]: value });
        console.log(`[patrimonio] ${label} -> ${value}`);
      }
      maxByPrefix.set(prefix, next);
      result.set(d.id, value);
      cfCache.set(d.id, { ...(cfCache.get(d.id) || {}), [field]: value });
      assigned++;
    } catch (err) {
      if (err.status === 403 || err.status === 401) {
        console.error(
          `[patrimonio] sem permissao para gravar no Ninja (${err.status}). Ative o escopo "Gerenciamento" no app de API, use NINJA_SCOPE="monitoring management" e de permissao de API Leitura/Gravacao ao campo "${field}".`
        );
        break; // nao adianta tentar os outros neste ciclo
      }
      if (err.status === 404 && /FIELD_NOT_FOUND/.test(err.message)) {
        console.error(
          `[patrimonio] ${label}: campo "${field}" nao existe para este dispositivo no Ninja. Confira o "Nome do campo" (PATRIMONIO_FIELD) e se o campo esta disponivel para a funcao dele (${roles.get(d.nodeRoleId) || '?'}).`
        );
        continue;
      }
      console.error(`[patrimonio] falha ao numerar ${label}: ${err.message}`);
    }
  }
  if (assigned) console.log(`[patrimonio] ${assigned} equipamento(s) numerado(s) no Ninja.`);
  return result;
}
