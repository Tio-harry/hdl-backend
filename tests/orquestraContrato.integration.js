const assert = require('node:assert/strict');
const { test } = require('node:test');
const express = require('express');
const { Pool } = require('pg');
const { mountOrquestraRouter } = require('../src/routes/orquestraRoutes');
const agenda = require('./fixtures/agendaPraca2721246');
const crm = require('./fixtures/crmGestaoContract989ca8e');

const TOKEN = 'fixture-orquestra-contrato';
const CAMPOS_EVENTO = ['id', 'identificador', 'data', 'hora_inicio', 'hora_fim', 'cidade', 'status_aceite_praca',
  'regiao', 'regiao_provisoria', 'qtd_recreadores', 'qtd_escalados', 'servico', 'revisao'];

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
    for (const table of ['regions', 'colaboradores', 'colaborador_perfil_equipe', 'eventos', 'servicos', 'escala_eventos']) {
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
        return { raw, dados: JSON.parse(raw).dados };
      },
    });
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    await client.query('ROLLBACK').catch(() => {});
    client.release();
    await pool.end();
  }
}

async function criarEvento(sql, id, { cidade = null, praca = null } = {}) {
  await sql(`
    INSERT INTO eventos (id, contratante_nome, endereco_evento, cidade, data_evento, hora_inicio, hora_fim,
                         status_aceite_praca, qtd_recreadores, servico_principal_id, valor_total, observacoes)
    VALUES ($1, 'Cliente Sigiloso', $2, $2, '10/05/2026', '14:00', '18:00', $3, 2, 's-1', 1500, 'Observação sigilosa')
  `, [id, cidade, praca]);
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

test('contrato ampliado continua legível pelo CRM 989ca8e e sem dados pessoais', async () => {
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

    // O leitor publicado aceita a resposta, preserva os campos conhecidos e ignora `regiao`, `regiao_provisoria` e `revisao` do evento.
    assert.deepEqual(crm.list(crm.evento)(lista.dados), [
      { id: 'evt-1', identificador: null, data: '2026-05-10', horaInicio: '14:00:00', horaFim: '18:00:00', cidade: null,
        statusAceitePraca: 'Recife PE', qtdRecreadores: 2, qtdEscalados: 1, servico: 'Serviço Um' },
      { id: 'evt-2', identificador: null, data: '2026-05-10', horaInicio: '14:00:00', horaFim: '18:00:00', cidade: 'Recife - PE',
        statusAceitePraca: 'Pendente Recife', qtdRecreadores: 2, qtdEscalados: 0, servico: 'Serviço Um' },
    ]);
    assert.deepEqual(crm.evento((await get('/eventos/evt-1')).dados), crm.evento(lista.dados[0]));
    assert.equal(crm.list(crm.integrante)(equipe.dados)[0].recreadorId, 'col-1');
    assert.equal(crm.list(crm.recreador)(recreadores.dados).length, 3);

    for (const { raw } of [lista, equipe, recreadores]) {
      assert.doesNotMatch(raw, /Rua Fict|sigilos|Residencial|CPF|987|1500/i);
    }
  });
});
