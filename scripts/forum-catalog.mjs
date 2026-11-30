import { sha } from './forum.mjs';

// PG16 dump/restore rewrites the varchar[] -> text[] cast into per-element
// casts in exactly these three legacy v7 objects. Preserve the canonical v7
// signatures and leave all other definitions (including any other drift) intact.
function normalizeRestoredV7Definition(key, row) {
  const expression = (statuses, restored) => {
    const items = statuses.map(status => restored
      ? `('${status}'::character varying)::text`
      : `'${status}'::character varying`).join(', ');
    return restored ? `((status)::text = ANY (ARRAY[${items}]))`
      : `((status)::text = ANY ((ARRAY[${items}])::text[]))`;
  };
  let statuses, field, render;
  if (key === 'constraints' && row.relname === 'forum_network_children' && row.conname === 'forum_network_children_status_chk') {
    statuses = ['active','disabled','provisioning','failed'];
  } else if (key === 'constraints' && row.relname === 'forum_network_policy_applications' && row.conname === 'forum_network_policy_applications_status_chk') {
    statuses = ['applied','skipped_duplicate','failed','partial'];
  }
  if (statuses) {
    field = 'definition';
    render = predicate => `CHECK (${predicate})`;
  } else if (key === 'indexes' && row.tablename === 'forum_network_policy_applications' && row.indexname === 'forum_network_policy_applications_version_uidx') {
    statuses = ['applied','skipped_duplicate'];
    field = 'indexdef';
    render = predicate => 'CREATE UNIQUE INDEX forum_network_policy_applications_version_uidx ON public.forum_network_policy_applications USING btree (policy_version) WHERE ' + predicate;
  }
  if (!field || row[field] !== render(expression(statuses,true))) return row;
  return {...row,[field]:render(expression(statuses,false))};
}

export async function publicCatalog(client) {
  const queries = {
    columns: "SELECT table_name,column_name,ordinal_position,data_type,udt_name,is_nullable,column_default,is_identity,identity_generation FROM information_schema.columns WHERE table_schema='public' ORDER BY table_name,ordinal_position",
    constraints: "SELECT t.relname,c.conname,pg_get_constraintdef(c.oid) AS definition FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace WHERE n.nspname='public' ORDER BY t.relname,c.conname",
    indexes: "SELECT tablename,indexname,indexdef FROM pg_indexes WHERE schemaname='public' ORDER BY tablename,indexname",
  };
  const result = {};
  for (const [key, query] of Object.entries(queries)) {
    const rows = (await client.query(query)).rows;
    result[key] = { count: rows.length, sha256: sha(JSON.stringify(rows.map(row => normalizeRestoredV7Definition(key, row)))) };
  }
  return result;
}
