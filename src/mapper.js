/**
 * Converte um device do NinjaOne (GET /v2/devices-detailed) nos campos do
 * ativo da Zendesk ITAM. As chaves batem com "Chave de campo" do Admin Center.
 * Chaves que nao existirem no tipo de ativo sao ignoradas automaticamente.
 */

const MOBILE_CLASSES = new Set(['ANDROID', 'APPLE_IOS', 'APPLE_IPADOS']);
const JUNK_SERIALS = new Set([
  '', '0', 'none', 'default string', 'to be filled by o.e.m.', 'system serial number',
  'not applicable', 'n/a', '123456789', '0123456789',
]);

export function isMobile(device) {
  return MOBILE_CLASSES.has(device.nodeClass);
}

function toIso(ts) {
  if (!ts) return null;
  const n = Number(ts);
  if (!Number.isFinite(n)) return null;
  // Ninja devolve epoch em segundos (com fracao). Normaliza para ms.
  return new Date(n > 1e12 ? n : n * 1000).toISOString();
}

function gb(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.round((n / 1024 ** 3) * 10) / 10;
}

function cleanSerial(...values) {
  for (const v of values) {
    if (v && !JUNK_SERIALS.has(String(v).trim().toLowerCase())) return String(v).trim();
  }
  return null;
}

function firstIpv4(list) {
  if (!Array.isArray(list)) return list || null;
  return list.find((ip) => /^\d+\.\d+\.\d+\.\d+$/.test(ip) && !ip.startsWith('169.254.')) || list[0] || null;
}

function systemVolume(device) {
  const vols = Array.isArray(device.volumes) ? device.volumes : [];
  return (
    vols.find((v) => /^c:?\\?$/i.test(v.name || '') || v.name === '/' || v.label === 'Macintosh HD') ||
    vols[0] ||
    null
  );
}

function encryptionStatus(device) {
  const vol = systemVolume(device);
  const bl = vol?.bitLockerStatus;
  if (bl) {
    const s = String(bl.protectionStatus ?? '').toUpperCase();
    if (s.includes('ON') || s === '1') return 'Criptografado (BitLocker)';
    if (s.includes('OFF') || s === '0') return 'Não criptografado';
    return bl.protectionStatus ? String(bl.protectionStatus) : null;
  }
  return null;
}

/**
 * Extrai um e-mail a partir do usuario do Ninja:
 *  - "joao@empresa.com"      -> ele mesmo
 *  - "EMPRESA\\joao" / "joao" -> joao@ZENDESK_USER_EMAIL_DOMAIN (se configurado)
 */
export function userEmail(userName, emailDomain) {
  if (!userName) return null;
  const u = String(userName).trim();
  if (u.includes('@')) return u.toLowerCase();
  if (!emailDomain) return null;
  const login = u.split('\\').pop().split('/').pop();
  return login ? `${login}@${emailDomain}`.toLowerCase() : null;
}

/** Monta os dados "brutos" do ativo (antes de checar o tipo de cada campo na Zendesk). */
export function buildAssetData(device, ctx) {
  const { orgMap, locationMap, loggedOn, ninjaBaseUrl } = ctx;
  const os = device.os || {};
  const system = device.system || {};
  const logged = loggedOn.get(device.id);

  // Dispositivo com agente reporta contato/SO; o "nao gerenciado" (cadastro manual) nao.
  const hasAgent = Boolean(device.lastContact || os.name) && !/UNMANAGED/i.test(device.nodeClass || '');

  const name = device.displayName || device.systemName || device.dnsName || `device-${device.id}`;

  const vols = Array.isArray(device.volumes) ? device.volumes.filter((v) => Number(v.capacity) > 0) : [];
  const capacity = vols.reduce((s, v) => s + Number(v.capacity || 0), 0);
  const free = vols.reduce((s, v) => s + Number(v.freeSpace || 0), 0);

  const osVersion = [os.releaseId, os.buildNumber].filter(Boolean).join(' / ') || null;
  const cpu = Array.isArray(device.processors) && device.processors[0]?.name ? device.processors[0].name.trim() : null;
  const ramBytes = device.memory?.capacity || system.totalPhysicalMemory;
  const bios = device.bios || {};

  return {
    // ----- campos padrao -----
    name,
    external_id: `ninja-${device.id}`,
    manufacturer: system.manufacturer || os.manufacturer || null,
    model: system.model || null,
    serial_number: cleanSerial(system.serialNumber, system.biosSerialNumber, bios.serialNumber),

    // ----- campos de Hardware (chaves do seu Admin Center) -----
    last_sync_timestamp: toIso(device.lastContact),
    operating_system: os.name || null,
    os_version: osVersion,
    ip_address: firstIpv4(device.ipAddresses),
    mac_address: Array.isArray(device.macAddresses) ? device.macAddresses[0] : device.macAddresses || null,
    storage_capacity: gb(capacity),
    free_storage: gb(free),
    enrollment_status: device.approvalStatus || null, // APPROVED / PENDING no Ninja
    udid: device.uid || null,
    encryption_status: encryptionStatus(device),
    managed: hasAgent, // com agente = gerenciado; cadastro manual = nao
    cpu_type: cpu,
    ram_total: gb(ramBytes),
    firmware_version: bios.smBiosVersion || bios.version || null,
    last_sign_in_timestamp: toIso(logged?.logonTime),

    // ----- campos extras (opcionais: so sao enviados se voce cria-los na Zendesk) -----
    agent_status: hasAgent ? (device.offline ? 'Offline' : 'Online') : 'Sem agente',
    device_class: device.nodeClass || null,
    last_logged_in_user: logged?.userName || device.lastLoggedInUser || null,
    ninja_url: `${ninjaBaseUrl}/#/deviceDashboard/${device.id}/overview`,
    ninja_organization: orgMap.get(device.organizationId) || null,

    // ----- usados para achar IDs na Zendesk (removidos antes de enviar) -----
    _orgName: orgMap.get(device.organizationId) || null,
    _locationName: locationMap.get(device.locationId) || null,
    _userName: logged?.userName || device.lastLoggedInUser || null,
  };
}

/** Indexa o usuario logado agora por deviceId (o login mais recente). */
export function indexLoggedOnByDevice(rows) {
  const map = new Map();
  for (const r of rows) {
    if (!r.userName) continue;
    const cur = map.get(r.deviceId);
    if (!cur || Number(r.logonTime || 0) > Number(cur.logonTime || 0)) map.set(r.deviceId, r);
  }
  return map;
}
