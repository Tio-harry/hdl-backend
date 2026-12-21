const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const pool = require('../src/db');
const { createAgendaOrderRouter } = require('../src/routes/agendaOrderRoutes');

test('Agenda persiste por usuário e ano sem modificar eventos', async t => {
  const client = await pool.connect();
  t.after(async () => {
    await client.query('ROLLBACK');
    client.release();
    await pool.end();
  });
  await client.query('BEGIN');
  await client.query(fs.readFileSync(path.join(__dirname, '../db/migrations/004_agenda_ordem.sql'), 'utf8'));
  await client.query(`
    INSERT INTO usuarios (id,nome,email,senha_hash,perfil) VALUES
      ('ana','Ana','ana@example.invalid','fixture','gestor'),
      ('bia','Bia','bia@example.invalid','fixture','operador');
    INSERT INTO eventos (id,contratante_nome,data_evento) VALUES
      ('a','Teste','10/05/2026'),('b','Teste','11/05/2026'),('c','Teste','12/05/2027');
  `);
  const events = async () => (await client.query('SELECT * FROM eventos ORDER BY id')).rows;
  const before = await events();
  const request = (user, ids, year = 2026) => new Promise((resolve, reject) => {
    const req = { method: ids ? 'PUT' : 'GET', url: '/agenda/ordem/' + year,
      auth: { usuario: { id: user } }, body: { ids, usuario_id: 'bia' } };
    const res = {
      status(code) { this.code = code; return this; },
      json(data) { resolve(this.code || data.dados); },
      sendStatus: resolve,
    };
    createAgendaOrderRouter(client)(req, res, error => reject(error || Error('Rota ausente')));
  });
  assert.equal(await request(null), 401);
  assert.equal(await request('ana', ['a', 'a']), 400);
  assert.equal(await request('ana', [{}]), 400);
  assert.deepEqual(await request('ana', ['b','c','a','excluido']), ['b','a']);
  assert.deepEqual(await request('ana'), ['b','a']);
  assert.deepEqual(await request('bia'), []);
  assert.deepEqual(await request('ana', undefined, 2027), []);
  assert.deepEqual(await request('bia', ['a','b']), ['a','b']);
  assert.deepEqual(await request('ana', []), []);
  assert.deepEqual(await request('ana'), []);
  assert.deepEqual(await request('bia'), ['a','b']);
  assert.deepEqual(await events(), before);
});
