class AppPackStore {
  constructor(store) { this.db = store.database; }
  list() { return this.db.prepare('SELECT id, plan_json AS plan, job_json AS job FROM app_packs ORDER BY created_at').all().map(row => ({id:row.id,plan:JSON.parse(row.plan),job:row.job ? JSON.parse(row.job) : null})); }
  get(id) { return this.list().find(row => row.id === id) || null; }
  savePlan(id, plan) {
    const now = new Date().toISOString();
    this.db.prepare('INSERT INTO app_packs(id,plan_json,created_at,updated_at) VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET plan_json=excluded.plan_json,updated_at=excluded.updated_at').run(id,JSON.stringify(plan),now,now);
  }
  saveJob(id, job) { this.db.prepare('UPDATE app_packs SET job_json=?,updated_at=? WHERE id=?').run(JSON.stringify(job),new Date().toISOString(),id); }
}
module.exports = {AppPackStore};
