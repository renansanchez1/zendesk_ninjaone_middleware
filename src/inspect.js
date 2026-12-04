/**
 * Mostra os perifericos vinculados a um PC no NinjaOne (sem gravar nada).
 *   npm run inspect               -> todos os PCs com perifericos
 *   npm run inspect -- RENANPC    -> so esse PC
 */
import { ninja } from './ninjaClient.js';
import { buildParentMap, isJunkPeripheral, isUnmanaged, readItamFields } from './peripherals.js';

const filter = (process.argv[2] || '').toLowerCase();

const [devices, relations, roles] = await Promise.all([
  ninja.getAllDevicesDetailed(),
  ninja.getAssetRelationships().catch((e) => {
    console.error(`Relacoes de ativos indisponiveis: ${e.message}`);
    return [];
  }),
  ninja.getRolesMap().catch(() => new Map()),
]);

const byId = new Map(devices.map((d) => [d.id, d]));
const parentOf = buildParentMap(relations, byId);
const unmanaged = devices.filter(isUnmanaged);

console.log(`Dispositivos: ${devices.length} | perifericos (nao gerenciados): ${unmanaged.length} | relacoes: ${relations.length}`);
console.log(`Exemplo cru de relacao: ${JSON.stringify(relations[0] ?? null)}\n`);

const children = new Map();
for (const [childId, { parentId, relation }] of parentOf) {
  if (!children.has(parentId)) children.set(parentId, []);
  children.get(parentId).push({ child: byId.get(childId), relation });
}

for (const [parentId, list] of children) {
  const pc = byId.get(parentId);
  const pcName = pc?.displayName || pc?.systemName || parentId;
  if (filter && !String(pcName).toLowerCase().includes(filter)) continue;
  console.log(`${pcName} (ninja-${parentId})`);
  for (const { child, relation } of list) {
    const itam = readItamFields(await ninja.getDeviceCustomFields(child.id).catch(() => null));
    const junk = isJunkPeripheral(child) ? '  [ignorado: nome tecnico]' : '';
    console.log(
      `  - ${child.displayName || child.systemName} | funcao: ${roles.get(child.nodeRoleId) || '?'} | relacao: ${relation || '?'} | serie: ${itam.serial_number || '-'}${junk}`
    );
  }
}

const orphans = unmanaged.filter((d) => !parentOf.has(d.id));
if (orphans.length) {
  console.log(`\nPerifericos sem PC vinculado: ${orphans.map((d) => d.displayName || d.id).join(', ')}`);
}
