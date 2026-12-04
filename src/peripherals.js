/**
 * Perifericos (dispositivos "nao gerenciados" do ITAM do NinjaOne) e o PC ao
 * qual estao vinculados (relacao de ativo, ex.: "Part of").
 *
 * O formato exato da resposta de relacoes varia; por isso a leitura abaixo e
 * tolerante a nomes de campos diferentes. Rode `npm run inspect` para ver a
 * resposta crua da sua conta.
 */

// Nomes "tecnicos" do Windows que nao sao equipamentos reais (ex.: HID\VID_1A2C&PID_...).
const JUNK_NAME = /^(HID|ACPI|USB|PCI|SWD|ROOT|BTHENUM|DISPLAY)\\/i;

export function isUnmanaged(device) {
  return /UNMANAGED/i.test(device.nodeClass || '');
}

export function isJunkPeripheral(device) {
  const name = device.displayName || device.systemName || '';
  return JUNK_NAME.test(name);
}

const first = (obj, keys) => {
  for (const k of keys) {
    const v = k.split('.').reduce((o, p) => (o == null ? o : o[p]), obj);
    if (v !== undefined && v !== null && v !== '') return v;
  }
  return null;
};

/** Normaliza uma relacao para { a, b, name }. */
function readRelation(r) {
  const a = first(r, [
    'entityId', '__entityId', 'sourceEntityId', 'fromEntityId', 'parentEntityId', 'nodeId', 'deviceId',
    'source.id', 'from.id', 'parent.id', 'entity.id',
  ]);
  const b = first(r, [
    'relEntityId', 'relatedEntityId', 'targetEntityId', 'toEntityId', 'childEntityId', 'relatedNodeId',
    'target.id', 'to.id', 'child.id', 'relatedEntity.id', 'relEntity.id',
  ]);
  const name = first(r, [
    'relationshipType.name', 'relationType.name', 'type.name', 'relationship', 'relation', 'name', 'type',
  ]);
  return { a: a == null ? null : Number(a), b: b == null ? null : Number(b), name: name ? String(name) : null };
}

/**
 * Mapa periferico -> { parentId, relation } a partir das relacoes de ativos.
 * Como a direcao da relacao pode variar, usamos o tipo dos dois lados:
 * o lado "nao gerenciado" e o periferico, o lado com agente e o PC.
 */
export function buildParentMap(relations, devicesById) {
  const parentOf = new Map();
  for (const raw of relations) {
    const { a, b, name } = readRelation(raw);
    const da = devicesById.get(a);
    const db = devicesById.get(b);
    if (!da || !db) continue;
    if (isUnmanaged(da) && !isUnmanaged(db)) parentOf.set(da.id, { parentId: db.id, relation: name });
    else if (isUnmanaged(db) && !isUnmanaged(da)) parentOf.set(db.id, { parentId: da.id, relation: name });
  }
  return parentOf;
}

/** Le os campos de ativo do ITAM do Ninja (serie, tag, compra, garantia). */
export function readItamFields(cf) {
  if (!cf || typeof cf !== 'object') return {};
  const get = (...keys) => first(cf, keys);
  const date = (v) => {
    if (!v) return null;
    const n = Number(v);
    if (Number.isFinite(n)) return new Date(n > 1e12 ? n : n * 1000).toISOString().slice(0, 10);
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
  };
  return {
    manufacturer: get('ninjaOneITAMManufacturer', 'manufacturer'),
    model: get('ninjaOneITAMModel', 'model'),
    serial_number: get('itamAssetSerialNumber', 'assetSerialNumber'),
    asset_tag: get('itamAssetId', 'assetId'),
    purchase_date: date(get('itamAssetPurchaseDate', 'purchaseDate')),
    purchase_cost: get('itamAssetPurchaseAmount', 'purchaseAmount') || null,
    warranty_expiration: date(get('itamAssetWarrantyEndDate', 'warrantyEndDate', 'itamAssetWarrantyExpiration')),
  };
}

/** Dados do ativo de um periferico, herdando usuario/organizacao/local do PC. */
export function buildPeripheralData(device, { roleName, parent, parentResolved, parentZendeskId, itam, ninjaBaseUrl }) {
  const name = device.displayName || device.systemName || `periferico-${device.id}`;
  return {
    name,
    external_id: `ninja-${device.id}`,
    ...itam,
    user_id: parentResolved?.user_id ?? null,
    organization_id: parentResolved?.organization_id ?? null,
    location_id: parentResolved?.location_id ?? null,

    managed: false,
    agent_status: 'Sem agente',
    device_class: roleName || 'Periférico',
    ninja_url: `${ninjaBaseUrl}/#/deviceDashboard/${device.id}/overview`,

    // Vinculo com o PC (campos opcionais na Zendesk)
    connected_to: parent ? parent.displayName || parent.systemName : null,
    // Campo "Vinculado ao PC" na Zendesk: lookup (aponta para o ativo do PC) ou texto (nome do PC).
    ativo_vinculado: parent ? { linkId: parentZendeskId || null, linkText: parent.displayName || parent.systemName } : null,
  };
}

/**
 * Texto com os perifericos de cada PC, para o campo "perifericos" do ativo do PC.
 * Ex.: "MON-001 · DELL SE2222H (Monitor)"
 */
export function buildPeripheralLists(parentOf, byId, roles, patrimonio) {
  const lists = new Map();
  const entries = [...parentOf.entries()].sort((a, b) => a[0] - b[0]);
  for (const [childId, { parentId }] of entries) {
    const child = byId.get(childId);
    if (!child) continue;
    const tag = patrimonio.get(childId);
    const role = roles.get(child.nodeRoleId);
    const line = `${tag ? `${tag} · ` : ''}${child.displayName || child.systemName}${role ? ` (${role})` : ''}`;
    if (!lists.has(parentId)) lists.set(parentId, []);
    lists.get(parentId).push(line);
  }
  return new Map([...lists].map(([id, lines]) => [id, lines.join('\n')]));
}
