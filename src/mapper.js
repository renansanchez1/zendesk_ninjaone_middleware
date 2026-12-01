/**
 * Transforma um dispositivo do NinjaOne (devices-detailed) + dados agregados
 * de software e usuario logado no payload de um ativo da Zendesk.
 *
 * Os nomes das chaves em custom_object_fields precisam bater com os campos
 * criados no objeto personalizado da gestao de ativos (veja o README).
 */

function msToIso(ms) {
  if (!ms) return null;
  // O Ninja costuma devolver timestamps em segundos (epoch). Normaliza.
  const millis = ms > 1e12 ? ms : ms * 1000;
  return new Date(millis).toISOString();
}

export function buildAssetRecord(device, { orgMap, softwareByDevice, userByDevice }) {
  const os = device.os || {};
  const system = device.system || {};
  const software = softwareByDevice.get(device.id) || [];

  // "Com quem esta" / quem usa: prioriza o usuario logado agora; cai para o ultimo logado.
  const currentUser =
    userByDevice.get(device.id) ||
    device.lastLoggedInUser ||
    null;

  const hostname = device.dnsName || device.systemName || device.displayName || `device-${device.id}`;

  // Resumo de software para caber num campo de texto do ativo (demo).
  const softwareNames = software.map((s) => s.name).filter(Boolean);
  const softwareSummary = softwareNames.slice(0, 30).join(', ');

  const fields = {
    ninja_device_id: String(device.id),
    hostname,
    status: device.offline ? 'offline' : 'online',
    last_contact: msToIso(device.lastContact),
    device_class: device.nodeClass || null,
    manufacturer: system.manufacturer || null,
    model: system.model || null,
    serial_number: system.biosSerialNumber || system.serialNumber || null,
    operating_system: os.name || null,
    os_version: os.buildNumber || os.releaseId || null,
    ip_address: Array.isArray(device.ipAddresses) ? device.ipAddresses[0] : device.ipAddresses || null,
    organization: orgMap.get(device.organizationId) || String(device.organizationId ?? ''),
    current_user: currentUser,
    software_count: software.length,
    software_summary: softwareSummary,
  };

  // Remove chaves nulas para nao sobrescrever com vazio no Zendesk.
  for (const key of Object.keys(fields)) {
    if (fields[key] === null || fields[key] === undefined) delete fields[key];
  }

  return {
    name: hostname,
    external_id: `ninja-${device.id}`,
    custom_object_fields: fields,
  };
}

/**
 * Indexa a lista de software por deviceId.
 */
export function groupSoftwareByDevice(softwareList) {
  const map = new Map();
  for (const item of softwareList) {
    const id = item.deviceId;
    if (!map.has(id)) map.set(id, []);
    map.get(id).push(item);
  }
  return map;
}

/**
 * Indexa o usuario logado por deviceId (pega o primeiro de cada device).
 */
export function indexUsersByDevice(loggedOnUsers) {
  const map = new Map();
  for (const item of loggedOnUsers) {
    const id = item.deviceId;
    if (!map.has(id) && item.userName) map.set(id, item.userName);
  }
  return map;
}
