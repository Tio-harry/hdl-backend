const { Router } = require('express');

function createAgendaOrderRouter(pool) {
  const router = Router();
  const path = '/agenda/ordem/:ano';

  async function handle(req, res, next) {
    const userId = req.auth?.usuario?.id;
    if (!userId) return res.sendStatus(401);
    const { ano } = req.params;
    if (!/^[1-9]\d{3}$/.test(ano)) return res.sendStatus(400);
    try {
      if (req.method !== 'PUT') {
        const { rows } = await pool.query(
          'SELECT ids FROM agenda_ordem WHERE usuario_id = $1 AND ano = $2', [userId, ano]
        );
        return res.json({ ok: true, dados: rows[0]?.ids ?? [] });
      }
      const ids = req.body?.ids;
      if (!Array.isArray(ids) || ids.some(id => typeof id !== 'string' || !id.trim() || id.length > 128 || id.includes('\0'))
          || new Set(ids).size !== ids.length) {
        return res.status(400).json({ ok: false, erro: 'Ordem inválida.' });
      }
      // Ignore cards deleted or rescheduled while the Agenda was open.
      const { rows } = await pool.query(`
        INSERT INTO agenda_ordem (usuario_id, ano, ids)
        VALUES ($1, $2, ARRAY(
          SELECT e.id FROM unnest($3::text[]) WITH ORDINALITY AS item(id, pos)
          JOIN eventos e ON e.id = item.id
          WHERE split_part(e.data_evento, '/', 3) = $2::integer::text
          ORDER BY item.pos
        ))
        ON CONFLICT (usuario_id, ano) DO UPDATE SET ids = EXCLUDED.ids
        RETURNING ids`, [userId, ano, ids]);
      return res.json({ ok: true, dados: rows[0].ids });
    } catch (error) {
      return next(error);
    }
  }
  router.get(path, handle);
  router.put(path, handle);
  return router;
}

module.exports = { createAgendaOrderRouter };
