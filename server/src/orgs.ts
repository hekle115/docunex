import { audit } from './audit.js';
import type { DbClient } from './db.js';
import { SECTORS, type CabinetSeed, type Sector } from './sectors.js';

/** Crea una organización con su administrador y los archivadores de su sector. Devuelve el id del usuario. */
export async function createOrg(c: DbClient, o: { orgName: string; sector: Sector; name: string; email: string; passwordHash: string; ip?: string }): Promise<string> {
  const org = await c.query('INSERT INTO orgs (name, sector) VALUES ($1, $2) RETURNING id', [o.orgName, o.sector]);
  const orgId = org.rows[0].id;
  const u = await c.query("INSERT INTO users (org_id, email, name, role, password_hash) VALUES ($1,$2,$3,'admin',$4) RETURNING id",
    [orgId, o.email, o.name, o.passwordHash]);
  let pos = 0;
  const insert = async (list: CabinetSeed[], parent: string | null) => {
    for (const cab of list) {
      const r = await c.query(
        'INSERT INTO cabinets (org_id, slug, name, retention_years, ai_excluded, keywords, position, parent_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id',
        [orgId, cab.slug, cab.name, cab.retention_years, cab.ai_excluded, cab.keywords, pos++, parent]);
      await insert(cab.children ?? [], r.rows[0].id);
    }
  };
  await insert(SECTORS[o.sector].cabinets, null);
  await audit(c, { orgId, userId: u.rows[0].id, action: 'organizacion.crear', ip: o.ip });
  return u.rows[0].id as string;
}
