const { createHash } = require('node:crypto');
const { normalizarPraca, regiaoDaPraca, pracaAindaAutomatica } = require('./pracasService');
const { eligible: visitaNoiteNatal } = require('./natalService');

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function civilDate(value) {
  if (typeof value !== 'string' || !ISO_DATE.test(value) || value.startsWith('0000')) return null;
  const date = new Date(value + 'T00:00:00Z');
  // UTC is used only to validate the calendar; no time zone conversion is applied.
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? value : null;
}

function horaCivil(value) {
  const match = /^(\d{1,2}):([0-5]\d)(?::([0-5]\d))?$/.exec(value?.trim());
  if (!match || Number(match[1]) > 23) return null;
  return match[1].padStart(2, '0') + ':' + match[2] + ':' + (match[3] ?? '00');
}

// Why an event has no usable date. Only the reason leaves the API, never the original text.
function motivoDaData(row) {
  const texto = String(row.data_texto ?? '').trim();
  if (!texto) return 'DATA_AUSENTE';
  if (row.data_civil !== null) return 'DATA_INVALIDA'; // recognized format, impossible calendar day
  const citadas = texto.match(/\d{1,4}([/-])\d{1,2}(?:\1\d{1,4})?/g) ?? [];
  return citadas.length > 1 ? 'DATA_MULTIPLA' : 'DATA_NAO_RECONHECIDA';
}

/** Problems in this event's own fields. Independent from the completeness of the list. */
function inconsistencias(row, data) {
  const lista = [];
  if (data === null) lista.push({ campo: 'data', motivo: motivoDaData(row) });
  for (const campo of ['hora_inicio', 'hora_fim']) {
    if (row[campo]?.trim() && horaCivil(row[campo]) === null) lista.push({ campo, motivo: 'HORARIO_INVALIDO' });
  }
  // Same rule as the Noite de Natal tab: the operational code, on December 24th.
  if (data !== null && row.codigos_operacionais.includes('natal_noite_visita') &&
      !visitaNoiteNatal({ data_evento: data, codigos_operacionais: row.codigos_operacionais }, Number(data.slice(0, 4)))) {
    lista.push({ campo: 'codigos_operacionais', motivo: 'DATA_INCOMPATIVEL' });
  }
  return lista;
}

function regiao(row) {
  return row.regiao_id === null ? null : { id: row.regiao_id, nome: row.regiao_nome };
}

function recreador(row) {
  return { id: row.id, nome: row.nome, regiao: regiao(row), ativo: row.ativo };
}

// Municipalities already recognized by the Gestão (PRACA_STATUS_LABEL_BY_NOME in index.js).
const CIDADES = new Map([
  'Recife - PE', 'Caruaru - PE', 'João Pessoa - PB', 'Fortaleza - CE', 'Natal - RN', 'São Paulo - SP',
].map((nome) => [normalizarPraca(nome), nome]));

// eventos.cidade receives the contract's full address. Only a field that is, as a whole, a known
// municipality with its UF is returned; a city is never extracted from inside a longer text.
function cidadeComprovada(value) {
  return CIDADES.get(normalizarPraca(value)) ?? null;
}

// Same praça the Agenda shows for the event. Address, cidade and the team's regions are never used.
function regiaoDoEvento(row) {
  const praca = regiaoDaPraca(row.status_aceite_praca, row.regioes ?? []);
  return praca && { id: praca.id, nome: praca.nome };
}

// Signature of the operational state, not a date. Names, address and payments stay out on purpose.
// regiao_provisoria is derived from the praça and the team below, so any change in it changes the signature.
// codigos_operacionais and inconsistencias are not part of it: consumers must read them again before acting.
// Changing this list or its order changes every revision: bump the "r1" prefix when doing so.
function revisao(item, servicoId, equipe) {
  const estado = [
    item.id, item.data, item.hora_inicio, item.hora_fim, item.cidade, item.status_aceite_praca,
    item.regiao?.id ?? null, item.qtd_recreadores, servicoId,
    equipe.map((integrante) => JSON.stringify(integrante)).sort(),
  ];
  return 'r1-' + createHash('sha256').update(JSON.stringify(estado)).digest('hex');
}

function evento(row) {
  const regiaoEvento = regiaoDoEvento(row);
  const qtdEscalados = Number(row.qtd_escalados);
  const item = {
    id: row.id,
    identificador: row.identificador,
    data: civilDate(row.data_civil),
    hora_inicio: horaCivil(row.hora_inicio),
    hora_fim: horaCivil(row.hora_fim),
    cidade: cidadeComprovada(row.cidade),
    status_aceite_praca: row.status_aceite_praca,
    regiao: regiaoEvento,
    regiao_provisoria: regiaoEvento !== null && qtdEscalados === 0 && pracaAindaAutomatica(row.status_aceite_praca),
    qtd_recreadores: row.qtd_recreadores,
    qtd_escalados: qtdEscalados,
    servico: row.servico,
  };
  return {
    ...item,
    codigos_operacionais: row.codigos_operacionais,
    inconsistencias: inconsistencias(row, item.data),
    revisao: revisao(item, row.servico_id ?? null, row.equipe ?? []),
  };
}

const RECREADORES = `
  SELECT c.id, c.nome_colaborador AS nome, c.ativo,
         r.id AS regiao_id, r.nome_regiao AS regiao_nome
  FROM colaboradores c
  LEFT JOIN colaborador_perfil_equipe p ON p.colaborador_id = c.id
  LEFT JOIN regions r ON r.id = p.region_id`;

async function listRecreadores(pool, regiaoId, ativo) {
  const { rows } = await pool.query(`
    ${RECREADORES}
    WHERE ($1::text IS NULL OR r.id = $1) AND ($2::boolean IS NULL OR c.ativo = $2)
    ORDER BY c.nome_colaborador, c.id
  `, [regiaoId, ativo]);
  return rows.map(recreador);
}

async function getRecreador(pool, id) {
  const { rows } = await pool.query(`${RECREADORES} WHERE c.id = $1`, [id]);
  return rows.length ? recreador(rows[0]) : null;
}

// Agenda dates are stored as text. Compare ISO civil days without a timestamp
// cast so malformed legacy rows cannot break a range query.
const EVENTOS = `
  SELECT e.id, NULLIF(BTRIM(e.identificador_interno), '') AS identificador,
         e.hora_inicio, e.hora_fim, e.cidade,
         NULLIF(BTRIM(e.status_aceite_praca), '') AS status_aceite_praca,
         e.qtd_recreadores, s.id AS servico_id, s.nome_servico AS servico,
         (SELECT COUNT(*) FROM escala_eventos ee WHERE ee.evento_id = e.id) AS qtd_escalados,
         (SELECT JSON_AGG(JSON_BUILD_ARRAY(ee.colaborador_id, NULLIF(BTRIM(ee.funcao), ''),
                                           NULLIF(BTRIM(ee.status_aceite), '')))
          FROM escala_eventos ee WHERE ee.evento_id = e.id) AS equipe,
         (SELECT JSON_AGG(JSON_BUILD_OBJECT('id', r.id, 'nome', r.nome_regiao, 'ativa', r.ativa)) FROM regions r) AS regioes,
         ARRAY(SELECT DISTINCT so.codigo_operacional FROM servicos so
               WHERE so.codigo_operacional IS NOT NULL AND (so.id = e.servico_principal_id OR so.id IN
                 (SELECT se.servico_id FROM servico_eventos se WHERE se.evento_id = e.id))
               ORDER BY so.codigo_operacional) AS codigos_operacionais,
         e.data_evento AS data_texto,
         CASE
           WHEN BTRIM(e.data_evento) ~ '^[0-9]{2}/[0-9]{2}/[0-9]{4}$'
             THEN SUBSTR(BTRIM(e.data_evento), 7, 4) || '-' ||
                  SUBSTR(BTRIM(e.data_evento), 4, 2) || '-' ||
                  SUBSTR(BTRIM(e.data_evento), 1, 2)
           WHEN BTRIM(e.data_evento) ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
             THEN BTRIM(e.data_evento)
         END AS data_civil
  FROM eventos e
  LEFT JOIN servicos s ON s.id = e.servico_principal_id`;

/**
 * Events of the period plus what had to be left out of it. Everything comes from a single statement, so the
 * list and the counters describe the same moment.
 * An event without a usable date is reported in every query, always as undetermined: an impossible date such as
 * 31/06 has an error in the day, the month or the year, so its legible part proves nothing about the period.
 */
async function listEventos(pool, inicio, fim, status) {
  const { rows } = await pool.query(`
    SELECT * FROM (${EVENTOS}) agenda
    WHERE (data_civil BETWEEN $1 AND $2
           -- Every possibly impossible date; civilDate below discards the valid ones (days 29 to 31).
           OR data_civil IS NULL OR data_civil < '0001'
           OR SUBSTR(data_civil, 6, 2) NOT BETWEEN '01' AND '12'
           OR SUBSTR(data_civil, 9, 2) NOT BETWEEN '01' AND '28')
      AND ($3::text IS NULL OR status_aceite_praca = $3)
    ORDER BY data_civil, id
  `, [inicio, fim, status]);

  const eventos = [];
  const registros = [];
  for (const row of rows) {
    const data = civilDate(row.data_civil);
    if (data === null) registros.push({ id: row.id, campo: 'data', motivo: motivoDaData(row), periodo: 'indeterminado' });
    else if (data >= inicio && data <= fim) eventos.push(evento(row));
  }
  return {
    eventos,
    qualidade: {
      // 'parcial' and omitidos_no_periodo are reserved in the contract for proven omissions; no current case is one.
      completude: registros.length ? 'indeterminada' : 'completa',
      retornados: eventos.length,
      omitidos_no_periodo: 0,
      omitidos_periodo_indeterminado: registros.length,
      registros,
    },
  };
}

async function getEvento(pool, id) {
  const { rows } = await pool.query(`${EVENTOS} WHERE e.id = $1`, [id]);
  return rows.length ? evento(rows[0]) : null;
}

async function getEquipe(pool, id) {
  const { rows } = await pool.query(`
    SELECT ee.colaborador_id AS recreador_id, COALESCE(c.nome_colaborador, ee.colaborador_nome) AS nome,
           r.id AS regiao_id, r.nome_regiao AS regiao_nome,
           NULLIF(BTRIM(ee.funcao), '') AS funcao, NULLIF(BTRIM(ee.status_aceite), '') AS status_aceite
    FROM eventos e
    LEFT JOIN escala_eventos ee ON ee.evento_id = e.id
    LEFT JOIN colaboradores c ON c.id = ee.colaborador_id
    LEFT JOIN colaborador_perfil_equipe p ON p.colaborador_id = c.id
    LEFT JOIN regions r ON r.id = p.region_id
    WHERE e.id = $1
    ORDER BY ee.created_at, ee.id
  `, [id]);
  if (!rows.length) return null;
  return rows.filter((row) => row.recreador_id !== null).map((row) => ({
    recreador_id: row.recreador_id,
    nome: row.nome,
    regiao: regiao(row),
    funcao: row.funcao,
    status_aceite: row.status_aceite,
  }));
}

module.exports = { civilDate, listRecreadores, getRecreador, listEventos, getEvento, getEquipe };
