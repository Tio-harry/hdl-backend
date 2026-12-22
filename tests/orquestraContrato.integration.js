const assert = require('node:assert/strict');
const { test } = require('node:test');
const express = require('express');
const { Pool } = require('pg');
const { mountOrquestraRouter } = require('../src/routes/orquestraRoutes');
const agenda = require('./fixtures/agendaPraca2721246');
const crm = require('./fixtures/crmGestaoContract69a24e6');

const TOKEN = 'fixture-orquestra-contrato';
const CAMPOS_EVENTO = ['id', 'identificador', 'data', 'hora_inicio', 'hora_fim', 'cidade', 'status_aceite_praca',
  'regiao', 'regiao_provisoria', 'qtd_recreadores', 'qtd_escalados', 'servico',
  'codigos_operacionais', 'inconsistencias', 'revisao'];

/** API real sobre tabelas temporárias do banco descartável; tudo é desfeito no fim. */
async function comApi(executar) {
  const url = URL.parse(process.env.DATABASE_URL ?? '');
  assert.ok(url?.protocol === 'postgresql:' && url.hostname === '127.0.0.1' &&
    url.pathname === '/hdl_ci_source' && !url.search && !url.hash, 'Use npm run test:ci:postgres com banco descartável.');
  const pool = new Pool({ connectionString: url.href });
  const client = await pool.connect();
  let server;
  try {
    await client.query('BEGIN');
    for (const table of ['regions', 'colaboradores', 'colaborador_perfil_equipe', 'eventos', 'servicos', 'servico_eventos', 'escala_eventos']) {
      await client.query(`CREATE TEMP TABLE ${table} (LIKE public.${table} INCLUDING DEFAULTS) ON COMMIT DROP`);
    }
    await client.query(`
      INSERT INTO regions (id, nome_regiao, sigla_regiao, ativa) VALUES
        ('r-rec', 'Recife - PE', 'REC', true), ('r-car', 'Caruaru - PE', 'PE', true),
        ('r-jp', 'João Pessoa - PB', 'JAMPA', true), ('r-for', 'Fortaleza - CE', 'FORT', true),
        ('r-nat', 'Natal - RN', 'RN', true), ('r-sp', 'São Paulo - SP', 'SP', false);
      INSERT INTO colaboradores (id, nome_colaborador, ativo)
        VALUES ('col-1', 'Pessoa Um', true), ('col-2', 'Pessoa Dois', true), ('col-3', 'Pessoa Três', true);
      INSERT INTO colaborador_perfil_equipe (colaborador_id, region_id, cpf, cidade)
        VALUES ('col-1', 'r-jp', 'CPF-SINTETICO', 'Cidade Residencial'), ('col-2', 'r-jp', null, null), ('col-3', 'r-rec', null, null);
      INSERT INTO servicos (id, nome_servico) VALUES ('s-1', 'Serviço Um'), ('s-2', 'Serviço Dois');
    `);
    const app = express();
    mountOrquestraRouter(app, { query(sql, params) {
      assert.match(sql.trim(), /^SELECT\b/);
      return client.query(sql, params);
    } }, TOKEN);
    server = await new Promise((resolve, reject) => {
      const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
      listener.once('error', reject);
    });
    await executar({
      sql: (texto, params) => client.query(texto, params),
      async get(suffix) {
        const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/integracao/v1' + suffix, {
          headers: { Authorization: 'Bearer ' + TOKEN },
        });
        const raw = await response.text();
        assert.equal(response.status, 200, raw);
        const corpo = JSON.parse(raw);
        return { raw, corpo, dados: corpo.dados, qualidade: corpo.qualidade };
      },
    });
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    await client.query('ROLLBACK').catch(() => {});
    client.release();
    await pool.end();
  }
}

async function criarEvento(sql, id, { cidade = null, praca = null, data = '10/05/2026', inicio = '14:00', fim = '18:00', servico = 's-1' } = {}) {
  await sql(`
    INSERT INTO eventos (id, contratante_nome, endereco_evento, cidade, data_evento, hora_inicio, hora_fim,
                         status_aceite_praca, qtd_recreadores, servico_principal_id, valor_total, observacoes)
    VALUES ($1, 'Cliente Sigiloso', $2, $2, $4, $5, $6, $3, 2, $7, 1500, 'Observação sigilosa')
  `, [id, cidade, praca, data, inicio, fim, servico]);
}

test('cidade só sai quando o campo inteiro é um município conhecido com UF', async () => {
  const casos = [
    // Endereços: a cidade dentro do texto não é extraída.
    ['Rua Fictícia das Flores, 123, Bairro Teste, Recife - PE', null],
    ['Recife - PE', 'Recife - PE'],
    ['  joao pessoa/pb ', 'João Pessoa - PB'],
    ['Natal, RN', 'Natal - RN'],
    ['Rua Fictícia das Flores, 123, Bairro Teste, Recife-PE, CEP 00000-000', null],
    ['Salão Natal - RN', null],
    ['Av. Caruaru, 45', null],
    // Legado: bairro, local, nome sem UF, UF trocada, município fora da lista e vazio.
    ['Bairro Teste', null],
    ['Buffet Exemplo - PE', null],
    ['Natal', null],
    ['Recife - PB', null],
    ['Cidade Inexistente - PE', null],
    ['   ', null],
    [null, null],
  ];
  await comApi(async ({ sql, get }) => {
    for (const [i, [cidade]] of casos.entries()) await criarEvento(sql, 'evt-' + i, { cidade });
    for (const [i, [cidade, esperado]] of casos.entries()) {
      const { dados, raw } = await get('/eventos/evt-' + i);
      assert.equal(dados.cidade, esperado, JSON.stringify(cidade));
      if (esperado === null && cidade?.trim()) assert.ok(!raw.includes(cidade.trim()), 'texto original exposto: ' + cidade);
    }
    const lista = await get('/eventos?inicio=2026-05-10&fim=2026-05-10');
    assert.equal(lista.dados.length, casos.length);
    assert.doesNotMatch(lista.raw, /Rua Fict|Bairro Teste|CEP|Buffet|Salão/);
    // O registro original continua como estava: a API só lê.
    const { rows } = await sql('SELECT cidade FROM eventos ORDER BY substr(id, 5)::int');
    assert.deepEqual(rows.map((row) => row.cidade), casos.map(([cidade]) => cidade));
  });
});

test('regiao é a praça que a Agenda mostra, com ou sem prefixo antigo', async () => {
  const recife = { id: 'r-rec', nome: 'Recife - PE' };
  const jampa = { id: 'r-jp', nome: 'João Pessoa - PB' };
  const fortaleza = { id: 'r-for', nome: 'Fortaleza - CE' };
  const natal = { id: 'r-nat', nome: 'Natal - RN' };
  const caruaru = { id: 'r-car', nome: 'Caruaru - PE' };
  const casos = [
    // "Pendente" e "OK" são prefixos antigos; a praça é a mesma.
    ['Pendente Recife', recife], ['OK Recife', recife], ['Recife PE', recife],
    ['Pendente João Pessoa', jampa], ['ok  joao pessoa pb', jampa], ['João Pessoa PB', jampa],
    ['Pendente Fortaleza', fortaleza], ['Fortaleza CE', fortaleza],
    ['Pendente Natal', natal], ['Natal RN', natal],
    ['Pendente Caruaru', caruaru], ['Caruaru PE', caruaru],
    ['São Paulo SP', null], // praça desativada: a Agenda também não a reconhece
    ['Praça Extinta', null], ['Pendente', null], ['REC', null], ['', null], [null, null],
  ];
  await comApi(async ({ sql, get }) => {
    for (const [i, [praca]] of casos.entries()) await criarEvento(sql, 'evt-' + i, { praca });
    const ativas = agenda.regioesAtivasAgenda((await sql('SELECT * FROM regions')).rows);
    for (const [i, [praca, esperado]] of casos.entries()) {
      const { dados } = await get('/eventos/evt-' + i);
      assert.deepEqual(dados.regiao, esperado, JSON.stringify(praca));
      assert.equal(dados.status_aceite_praca, praca?.trim() || null); // campo original preservado
      // Mesma classificação da tela: o nome exibido só é o de uma praça oficial quando a API informa essa praça.
      const naTela = agenda.eventoPracaNormalizada(praca, ativas);
      const oficial = ativas.find((regiao) => agenda.nomePracaAgenda(regiao) === naTela);
      assert.equal(dados.regiao?.id ?? null, oficial?.id ?? null, 'diverge da Agenda: ' + praca);
    }

    // Endereço, cidade e região da equipe não interferem na praça.
    await sql("INSERT INTO escala_eventos (id, evento_id, colaborador_id) VALUES ('esc-1', 'evt-0', 'col-1'), ('esc-2', 'evt-0', 'col-2'), ('esc-3', 'evt-13', 'col-1')");
    assert.deepEqual((await get('/eventos/evt-0')).dados.regiao, recife);
    assert.equal((await get('/eventos/evt-13')).dados.regiao, null);
    await criarEvento(sql, 'evt-difere', { cidade: 'Caruaru - PE', praca: 'Pendente Recife' });
    const difere = (await get('/eventos/evt-difere')).dados;
    assert.equal(difere.cidade, 'Caruaru - PE');
    assert.deepEqual(difere.regiao, recife);

    // Duas regiões ativas para a mesma praça: não há como escolher.
    await sql("INSERT INTO regions (id, nome_regiao) VALUES ('r-rec-2', 'Recife')");
    assert.equal((await get('/eventos/evt-1')).dados.regiao, null);
  });
});

test('regiao_provisoria indica só a praça automática de evento ainda sem equipe', async () => {
  await comApi(async ({ sql, get }) => {
    const ler = async (id) => (await get('/eventos/' + id)).dados;
    const recife = { id: 'r-rec', nome: 'Recife - PE' };

    // Evento novo: a praça vem do valor padrão da coluna, como no Gerador de Contratos.
    await sql("INSERT INTO eventos (id, contratante_nome, data_evento) VALUES ('evt-novo', 'Cliente Sigiloso', '10/05/2026')");
    const novo = await ler('evt-novo');
    assert.equal(novo.status_aceite_praca, 'Pendente Recife');
    assert.deepEqual(novo.regiao, recife); // a praça da Agenda continua informada
    assert.equal(novo.regiao_provisoria, true);
    assert.deepEqual((await get('/eventos?inicio=2026-05-10&fim=2026-05-10')).dados, [novo]);

    // Com alguém escalado deixa de ser provisória, qualquer que seja a região da pessoa; a praça não muda.
    await sql("INSERT INTO escala_eventos (id, evento_id, colaborador_id) VALUES ('esc-1', 'evt-novo', 'col-1')");
    const escalado = await ler('evt-novo');
    assert.equal(escalado.regiao_provisoria, false);
    assert.deepEqual(escalado.regiao, recife);
    assert.notEqual(escalado.revisao, novo.revisao);

    // Escala esvaziada sem escolha de praça: volta a ser possivelmente provisória.
    await sql("DELETE FROM escala_eventos WHERE id = 'esc-1'");
    assert.deepEqual(await ler('evt-novo'), novo);

    // Escolha manual, ainda sem equipe: não é provisória, inclusive quando a pessoa confirma Recife.
    for (const praca of ['Recife PE', 'Fortaleza CE']) {
      await sql("UPDATE eventos SET status_aceite_praca = $1 WHERE id = 'evt-novo'", [praca]);
      const escolhido = await ler('evt-novo');
      assert.equal(escolhido.regiao_provisoria, false, praca);
      assert.notEqual(escolhido.revisao, novo.revisao, praca);
    }

    // Outros prefixos antigos foram escolhidos por alguém; sem praça reconhecida não há o que marcar.
    for (const [i, praca] of ['OK Recife', 'Pendente João Pessoa', 'Praça Extinta', '', null].entries()) {
      await criarEvento(sql, 'evt-' + i, { praca });
      assert.equal((await ler('evt-' + i)).regiao_provisoria, false, JSON.stringify(praca));
    }
  });
});

test('revisao muda a cada alteração operacional e só nelas', async () => {
  await comApi(async ({ sql, get }) => {
    await criarEvento(sql, 'evt-1', { cidade: 'Rua Fictícia, 1', praca: 'Recife PE' });
    await criarEvento(sql, 'evt-2', { cidade: 'Rua Fictícia, 1', praca: 'Recife PE' });
    await sql("INSERT INTO escala_eventos (id, evento_id, colaborador_id, funcao, status_aceite) VALUES ('esc-1', 'evt-1', 'col-1', 'Recreador', 'Pendente')");
    const revisao = async () => {
      const { dados } = await get('/eventos/evt-1');
      assert.match(dados.revisao, /^r1-[0-9a-f]{64}$/);
      const lista = (await get('/eventos?inicio=2026-01-01&fim=2026-12-31')).dados;
      assert.equal(lista.find((item) => item.id === 'evt-1').revisao, dados.revisao, 'lista e detalhe divergem');
      return dados.revisao;
    };
    const vistas = new Set([await revisao()]);
    assert.equal(await revisao(), [...vistas][0], 'consultas repetidas devem repetir a revisão');
    assert.notEqual((await get('/eventos/evt-2')).dados.revisao, [...vistas][0]);

    const operacionais = [
      ['data', "UPDATE eventos SET data_evento = '11/05/2026' WHERE id = 'evt-1'"],
      ['hora de início', "UPDATE eventos SET hora_inicio = '15:00' WHERE id = 'evt-1'"],
      ['hora de fim', "UPDATE eventos SET hora_fim = '19:00' WHERE id = 'evt-1'"],
      ['praça e região', "UPDATE eventos SET status_aceite_praca = 'João Pessoa PB' WHERE id = 'evt-1'"],
      ['estado da praça', "UPDATE eventos SET status_aceite_praca = 'Pendente João Pessoa' WHERE id = 'evt-1'"],
      ['cidade', "UPDATE eventos SET cidade = 'João Pessoa - PB' WHERE id = 'evt-1'"],
      ['quantidade', "UPDATE eventos SET qtd_recreadores = 3 WHERE id = 'evt-1'"],
      ['serviço', "UPDATE eventos SET servico_principal_id = 's-2' WHERE id = 'evt-1'"],
      ['inclusão', "INSERT INTO escala_eventos (id, evento_id, colaborador_id, funcao, status_aceite) VALUES ('esc-2', 'evt-1', 'col-2', 'Recreador', 'Pendente')"],
      ['substituição com a mesma quantidade', "UPDATE escala_eventos SET colaborador_id = 'col-3' WHERE id = 'esc-2'"],
      ['função', "UPDATE escala_eventos SET funcao = 'Motorista' WHERE id = 'esc-2'"],
      ['aceite', "UPDATE escala_eventos SET status_aceite = 'Confirmado' WHERE id = 'esc-2'"],
      ['funções trocadas entre integrantes', "UPDATE escala_eventos SET funcao = CASE id WHEN 'esc-1' THEN 'Motorista' ELSE 'Recreador' END WHERE evento_id = 'evt-1'"],
      ['remoção', "DELETE FROM escala_eventos WHERE id = 'esc-1'"],
    ];
    for (const [nome, comando] of operacionais) {
      await sql(comando);
      const atual = await revisao();
      assert.ok(!vistas.has(atual), 'não detectou: ' + nome);
      vistas.add(atual);
    }

    const antes = await revisao();
    const outras = [
      ['pagamento da escala', "UPDATE escala_eventos SET status_pagamento = 'Pago', valor_recreador = 150, updated_at = now() + interval '1 day'"],
      ['valores e observações', "UPDATE eventos SET valor_total = 1, observacoes = 'outra', status_financeiro = 'Finalizado' WHERE id = 'evt-1'"],
      ['contratante e endereço', "UPDATE eventos SET contratante_nome = 'Outro', endereco_evento = 'Outra rua' WHERE id = 'evt-1'"],
      ['nome no cadastro', "UPDATE colaboradores SET nome_colaborador = 'Nome Corrigido'"],
      ['região do recreador', "UPDATE colaborador_perfil_equipe SET region_id = 'r-car'"],
      ['nome do serviço', "UPDATE servicos SET nome_servico = nome_servico || ' (novo nome)'"],
      ['outro evento', "INSERT INTO escala_eventos (id, evento_id, colaborador_id) VALUES ('esc-9', 'evt-2', 'col-1')"],
    ];
    for (const [nome, comando] of outras) {
      await sql(comando);
      assert.equal(await revisao(), antes, 'mudou sem alteração operacional: ' + nome);
    }

    // A ordem de gravação não interfere; voltar ao mesmo estado volta à mesma revisão (limitação documentada).
    await sql("INSERT INTO escala_eventos (id, evento_id, colaborador_id, created_at) VALUES ('esc-a', 'evt-1', 'col-1', '2026-01-01'), ('esc-b', 'evt-1', 'col-2', '2026-01-02')");
    const ordemA = await revisao();
    await sql("DELETE FROM escala_eventos WHERE id IN ('esc-a', 'esc-b')");
    assert.equal(await revisao(), antes);
    await sql("INSERT INTO escala_eventos (id, evento_id, colaborador_id, created_at) VALUES ('esc-d', 'evt-1', 'col-2', '2026-01-01'), ('esc-c', 'evt-1', 'col-1', '2026-01-02')");
    assert.equal(await revisao(), ordemA);
  });
});

test('contrato ampliado continua legível pelo CRM 69a24e6 e sem dados pessoais', async () => {
  await comApi(async ({ sql, get }) => {
    await criarEvento(sql, 'evt-1', { cidade: 'Rua Fictícia das Flores, 123, Recife - PE', praca: 'Recife PE' });
    await criarEvento(sql, 'evt-2', { cidade: 'Recife - PE', praca: 'Pendente Recife' });
    await sql(`INSERT INTO escala_eventos (id, evento_id, colaborador_id, funcao, status_aceite, valor_recreador, observacao_escala)
               VALUES ('esc-1', 'evt-1', 'col-1', 'Recreador', 'Confirmado', 987, 'Observação sigilosa')`);
    const lista = await get('/eventos?inicio=2026-05-01&fim=2026-05-31');
    const equipe = await get('/eventos/evt-1/equipe');
    const recreadores = await get('/recreadores');

    for (const item of lista.dados) assert.deepEqual(Object.keys(item).sort(), [...CAMPOS_EVENTO].sort());
    assert.deepEqual(Object.keys(equipe.dados[0]).sort(), ['funcao', 'nome', 'recreador_id', 'regiao', 'status_aceite']);

    // O leitor publicado aceita a resposta, preserva os campos conhecidos e ignora os que ainda não conhece.
    const lida = crm.list(crm.eventoNoPeriodo('2026-05-01', '2026-05-31'))(lista.dados);
    assert.deepEqual([lida.completeness, lida.received, lida.rejected], ['complete', 2, 0]);
    const recife = { id: 'r-rec', nome: 'Recife - PE' };
    assert.deepEqual(lida.items, [
      { id: 'evt-1', identificador: null, data: '2026-05-10', horaInicio: '14:00:00', horaFim: '18:00:00', cidade: null,
        statusAceitePraca: 'Recife PE', regiao: recife, regiaoProvisoria: false, regiaoSituacao: 'registrada',
        qtdRecreadores: 2, qtdEscalados: 1, servico: 'Serviço Um', revisao: lista.dados[0].revisao },
      { id: 'evt-2', identificador: null, data: '2026-05-10', horaInicio: '14:00:00', horaFim: '18:00:00', cidade: 'Recife - PE',
        statusAceitePraca: 'Pendente Recife', regiao: recife, regiaoProvisoria: true, regiaoSituacao: 'provisoria',
        qtdRecreadores: 2, qtdEscalados: 0, servico: 'Serviço Um', revisao: lista.dados[1].revisao },
    ]);
    assert.deepEqual(crm.evento((await get('/eventos/evt-1')).dados), crm.evento(lista.dados[0]));
    assert.equal(crm.wholeList(crm.integrante)(equipe.dados)[0].recreadorId, 'col-1');
    assert.equal(crm.list(crm.recreador)(recreadores.dados).items.length, 3);

    // Limitação conhecida, motivo para não ativar a integração antes de adequar o CRM: ele não lê `qualidade`.
    await criarEvento(sql, 'evt-omitido', { data: '10/05, 17/05' });
    const comOmissao = await get('/eventos?inicio=2026-05-01&fim=2026-05-31');
    assert.equal(comOmissao.qualidade.completude, 'indeterminada');
    assert.equal(crm.list(crm.evento)(comOmissao.dados).completeness, 'complete');

    for (const { raw } of [lista, equipe, recreadores]) {
      assert.doesNotMatch(raw, /Rua Fict|sigilos|Residencial|CPF|987|1500/i);
    }
  });
});

test('qualidade informa em toda consulta os eventos sem data utilizável, sem atribuí-los ao período', async () => {
  const casos = [
    // [id, data gravada, motivo]
    ['multipla', '03/05, 10/05 a 17/05', 'DATA_MULTIPLA'],
    ['multipla-traco', '03/05-10/05', 'DATA_MULTIPLA'],
    ['multipla-ano', '03/05/2026 e 04/05/2026', 'DATA_MULTIPLA'],
    ['ausente', '   ', 'DATA_AUSENTE'],
    ['sem-ano', '10/05', 'DATA_NAO_RECONHECIDA'],
    ['texto', 'a combinar', 'DATA_NAO_RECONHECIDA'],
    ['ano-curto', '10/05/26', 'DATA_NAO_RECONHECIDA'],
    ['com-hora', '10/05/2026 14:00', 'DATA_NAO_RECONHECIDA'],
    // Data impossível: o erro pode estar no dia, no mês ou no ano, então nem o mês escrito situa o evento.
    ['fevereiro-31', '31/02/2026', 'DATA_INVALIDA'],
    ['fevereiro-29', '29/02/2026', 'DATA_INVALIDA'],
    ['dia-32', '32/05/2026', 'DATA_INVALIDA'],
    ['dia-00', '2026-05-00', 'DATA_INVALIDA'],
    ['dia-31-junho', '31/06/2026', 'DATA_INVALIDA'],
    ['mes-13', '10/13/2026', 'DATA_INVALIDA'],
    ['mes-13-outro-ano', '10/13/2025', 'DATA_INVALIDA'],
    ['ano-zero', '10/05/0000', 'DATA_INVALIDA'],
  ];
  const consultas = ['inicio=2026-05-01&fim=2026-05-31', 'inicio=2026-05-10&fim=2026-05-20', 'inicio=2026-06-01&fim=2026-06-30'];
  await comApi(async ({ sql, get }) => {
    const ler = async (consulta) => {
      const resposta = await get('/eventos?' + consulta);
      const { qualidade, dados } = resposta;
      assert.deepEqual(Object.keys(resposta.corpo), ['ok', 'dados', 'qualidade']);
      assert.deepEqual(Object.keys(qualidade), ['completude', 'retornados', 'omitidos_no_periodo', 'omitidos_periodo_indeterminado', 'registros']);
      // Os contadores sempre fecham com o que a resposta traz.
      assert.equal(qualidade.retornados, dados.length);
      assert.equal(qualidade.omitidos_no_periodo, qualidade.registros.filter((item) => item.periodo === 'no_periodo').length);
      assert.equal(qualidade.omitidos_periodo_indeterminado, qualidade.registros.filter((item) => item.periodo === 'indeterminado').length);
      assert.equal(qualidade.omitidos_no_periodo + qualidade.omitidos_periodo_indeterminado, qualidade.registros.length);
      assert.ok(dados.every((item) => item.data !== null && !qualidade.registros.some(({ id }) => id === item.id)));
      return resposta;
    };
    const vazia = { completude: 'completa', retornados: 0, omitidos_no_periodo: 0, omitidos_periodo_indeterminado: 0, registros: [] };
    assert.deepEqual((await ler(consultas[0])).qualidade, vazia); // vazio legítimo

    // Datas válidas nas bordas: só entra o que está no período, e o que está fora não conta como omissão.
    for (const [id, data] of [['a-31', '31/03/2026'], ['a-29', '29/02/2028'], ['b-0', '30/04/2026'], ['b-1', '01/05/2026'], ['b-2', ' 2026-05-09 '], ['b-3', '10/05/2026'], ['b-4', '20/05/2026'], ['b-5', '21/05/2026'], ['b-6', '31/05/2026']]) {
      await criarEvento(sql, id, { data });
    }
    assert.deepEqual((await ler(consultas[0])).dados.map(({ id }) => id), ['b-1', 'b-2', 'b-3', 'b-4', 'b-5', 'b-6']);
    const recorte = await ler(consultas[1]);
    assert.deepEqual(recorte.dados.map(({ id }) => id), ['b-3', 'b-4']);
    assert.deepEqual(recorte.qualidade, { ...vazia, retornados: 2 });
    assert.deepEqual((await ler(consultas[2])).qualidade, vazia);

    // Cada registro sozinho: motivo, posição e estado da consulta.
    for (const [id, data, motivo] of casos) {
      await criarEvento(sql, id, { data });
      for (const consulta of [...consultas, 'inicio=2026-02-01&fim=2026-02-28', 'inicio=2026-07-01&fim=2026-07-31']) {
        const { qualidade, raw } = await ler(consulta);
        assert.deepEqual(qualidade.registros, [{ id, campo: 'data', motivo, periodo: 'indeterminado' }], id + ' em ' + consulta);
        assert.deepEqual([qualidade.completude, qualidade.omitidos_no_periodo, qualidade.omitidos_periodo_indeterminado], ['indeterminada', 0, 1]);
        if (data.trim()) assert.ok(!raw.includes(JSON.stringify(data).slice(1, -1)), 'texto original exposto: ' + data);
      }
      const detalhe = (await get('/eventos/' + id)).corpo;
      assert.deepEqual(Object.keys(detalhe), ['ok', 'dados']); // completude é da lista; o detalhe só traz a qualidade do evento
      assert.equal(detalhe.dados.data, null);
      assert.deepEqual(detalhe.dados.inconsistencias, [{ campo: 'data', motivo }]);
      await sql('DELETE FROM eventos WHERE id = $1', [id]);
    }

    // Motivos diferentes na mesma consulta.
    for (const id of ['multipla', 'sem-ano', 'dia-32']) await criarEvento(sql, id, { data: casos.find(([caso]) => caso === id)[1], praca: id === 'sem-ano' ? 'Natal RN' : 'Recife PE' });
    const juntos = (await ler(consultas[0])).qualidade;
    assert.deepEqual([juntos.completude, juntos.retornados, juntos.omitidos_no_periodo, juntos.omitidos_periodo_indeterminado], ['indeterminada', 6, 0, 3]);
    assert.deepEqual(juntos.registros.map((item) => item.motivo).sort(), ['DATA_INVALIDA', 'DATA_MULTIPLA', 'DATA_NAO_RECONHECIDA']);
    // O filtro vale igualmente para eventos e omissões.
    const natal = await ler(consultas[0] + '&status=Natal%20RN');
    assert.deepEqual(natal.dados, []);
    assert.deepEqual(natal.qualidade, { ...vazia, completude: 'indeterminada', omitidos_periodo_indeterminado: 1,
      registros: [{ id: 'sem-ano', campo: 'data', motivo: 'DATA_NAO_RECONHECIDA', periodo: 'indeterminado' }] });
    assert.deepEqual((await ler(consultas[0] + '&status=Fortaleza%20CE')).qualidade, vazia);
  });
});

test('inconsistencias distingue horário ausente de inválido, sem afetar a completude', async () => {
  const casos = [
    ['14:00', '18:00', '14:00:00', '18:00:00', []],
    ['9:05', ' 11:10:30 ', '09:05:00', '11:10:30', []],
    ['22:00', '01:00', '22:00:00', '01:00:00', []], // termina no dia seguinte: legítimo
    [null, '  ', null, null, []],
    ['14:00', '14:00 a 16:00 às 18:00', '14:00:00', null, ['hora_fim']],
    ['25:00', 'a combinar', null, null, ['hora_inicio', 'hora_fim']],
    ['14h', '18:60', null, null, ['hora_inicio', 'hora_fim']],
  ];
  await comApi(async ({ sql, get }) => {
    for (const [i, [inicio, fim]] of casos.entries()) await criarEvento(sql, 'evt-' + i, { inicio, fim });
    const lista = await get('/eventos?inicio=2026-05-10&fim=2026-05-10');
    assert.equal(lista.qualidade.completude, 'completa'); // completa, mesmo com eventos inconsistentes
    assert.equal(lista.qualidade.retornados, casos.length);
    assert.doesNotMatch(lista.raw, /combinar|16:00|14h|18:60/);
    for (const [i, [, , inicio, fim, campos]] of casos.entries()) {
      const { dados } = await get('/eventos/evt-' + i);
      assert.deepEqual([dados.hora_inicio, dados.hora_fim], [inicio, fim]);
      assert.deepEqual(dados.inconsistencias, campos.map((campo) => ({ campo, motivo: 'HORARIO_INVALIDO' })));
      assert.deepEqual(lista.dados.find(({ id }) => id === dados.id), dados);
    }
  });
});

test('codigos_operacionais identifica a Noite de Natal pela classificação oficial', async () => {
  await comApi(async ({ sql, get }) => {
    await sql(`INSERT INTO servicos (id, nome_servico, codigo_operacional) VALUES
      ('s-noite', 'Visita Noite de Natal', 'natal_noite_visita'), ('s-noel', 'Papai Noel', 'natal_papai_noel')`);
    const adicional = (evento, servico) => sql('INSERT INTO servico_eventos (id, evento_id, servico_id) VALUES ($1, $2, $3)', [evento + servico, evento, servico]);
    const ler = async (id) => (await get('/eventos/' + id)).dados;
    const divergente = [{ campo: 'codigos_operacionais', motivo: 'DATA_INCOMPATIVEL' }];

    await criarEvento(sql, 'principal', { data: '24/12/2026', servico: 's-noite' });
    await criarEvento(sql, 'adicional', { data: '24/12/2026' });
    await adicional('adicional', 's-noite');
    await criarEvento(sql, 'ambos', { data: '24/12/2026', servico: 's-noite' });
    for (const servico of ['s-noite', 's-noel', 's-1']) await adicional('ambos', servico);
    // Data e texto sozinhos não classificam.
    await criarEvento(sql, 'convencional', { data: '24/12/2026' });
    await sql("UPDATE eventos SET servico_contratado = 'Visita Noite de Natal com Papai Noel' WHERE id = 'convencional'");
    await criarEvento(sql, 'papai-noel', { data: '24/12/2026', servico: 's-noel' });
    await criarEvento(sql, 'outra-data', { data: '23/12/2026', servico: 's-noite' });
    await criarEvento(sql, 'sem-data', { data: '24/12', servico: 's-noite' });

    for (const [id, codigos, inconsistencias] of [
      ['principal', ['natal_noite_visita'], []],
      ['adicional', ['natal_noite_visita'], []],
      ['ambos', ['natal_noite_visita', 'natal_papai_noel'], []],
      ['convencional', [], []],
      ['papai-noel', ['natal_papai_noel'], []],
      ['outra-data', ['natal_noite_visita'], divergente],
      ['sem-data', ['natal_noite_visita'], [{ campo: 'data', motivo: 'DATA_NAO_RECONHECIDA' }]],
    ]) {
      const dados = await ler(id);
      assert.deepEqual(dados.codigos_operacionais, codigos, id);
      assert.deepEqual(dados.inconsistencias, inconsistencias, id);
    }
    // Os eventos natalinos continuam na lista, com ou sem rota: a alocação não muda a classificação.
    const consulta = '/eventos?inicio=2026-12-24&fim=2026-12-24';
    const semRota = await get(consulta);
    assert.deepEqual(semRota.dados.map(({ id }) => id), ['adicional', 'ambos', 'convencional', 'papai-noel', 'principal']);
    await sql('CREATE TEMP TABLE natal_visitas (evento_id text, rota_id text) ON COMMIT DROP');
    await sql("INSERT INTO natal_visitas VALUES ('principal', 'rota-1'), ('adicional', null)");
    assert.deepEqual((await get(consulta)).corpo, semRota.corpo);
  });
});

test('revisao r1 mantém a composição publicada e não cobre os campos de qualidade', async () => {
  await comApi(async ({ sql, get }) => {
    await criarEvento(sql, 'evt-r1', { cidade: 'Recife - PE', praca: 'Recife PE' });
    await sql("INSERT INTO escala_eventos (id, evento_id, colaborador_id, funcao, status_aceite) VALUES ('esc-1', 'evt-r1', 'col-3', 'Recreador', 'Confirmado')");
    const ler = async () => (await get('/eventos/evt-r1')).dados;
    // Valor calculado pelo código publicado em 4570bad: se mudar, toda referência guardada pelos consumidores fica inválida.
    assert.equal((await ler()).revisao, 'r1-2dd2c3c40b81d46dbb8b7e7af0ed7b54da052f27bddbbcf0cc383be378bc7847');

    // Limitações documentadas: a revisão igual não garante que o evento continue elegível.
    await sql("UPDATE eventos SET hora_fim = NULL WHERE id = 'evt-r1'");
    const ausente = await ler();
    await sql("UPDATE eventos SET hora_fim = 'a combinar' WHERE id = 'evt-r1'");
    const invalido = await ler();
    assert.equal(invalido.revisao, ausente.revisao);
    assert.notDeepEqual(invalido.inconsistencias, ausente.inconsistencias);
    await sql("INSERT INTO servicos (id, nome_servico, codigo_operacional) VALUES ('s-noite', 'Visita Noite de Natal', 'natal_noite_visita')");
    await sql("INSERT INTO servico_eventos (id, evento_id, servico_id) VALUES ('se-1', 'evt-r1', 's-noite')");
    const natalino = await ler();
    assert.equal(natalino.revisao, ausente.revisao);
    assert.deepEqual(natalino.codigos_operacionais, ['natal_noite_visita']);
  });
});
