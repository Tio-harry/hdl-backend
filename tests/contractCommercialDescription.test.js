const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const { parseContractText } = require('../src/services/contractTextParser');
const { organizeContractTextWithAI } = require('../src/services/aiContractOrganizerService');
const input = fs.readFileSync(path.join(__dirname, 'contract-parser-cases/ex13-pool-party-hs/entrada.txt'), 'utf8');
const service = 'Pool Party Básico com 02 recreadores';

test('commercial fixture preserves every field', () => {
  const expected = JSON.parse(fs.readFileSync(path.join(__dirname, 'contract-parser-cases/ex13-pool-party-hs/esperado.json'), 'utf8'));
  const actual = parseContractText(input).extracted;
  for (const [field, value] of Object.entries(expected)) {
    assert.deepEqual(actual[field], value === null ? 'Não informado' : value, field);
  }
});

test('all requested hour spellings preserve start, official arrival and default end', () => {
  for (const [token, start] of [['14h', '14:00'], ['14hs', '14:00'], ['14HS', '14:00'], ['14 hs', '14:00'],
    ['14:00hs', '14:00'], ['14h30', '14:30'], ['14h30min', '14:30'], ['14 horas', '14:00']]) {
    const actual = parseContractText(input.replace('14hs', token)).extracted;
    assert.equal(actual.horario_inicio, start, token);
    assert.equal(actual.horario_fim, start === '14:30' ? '17:30' : '17:00', token);
    assert.equal(actual.horario_chegada, start === '14:30' ? '14:10' : '13:40', token);
  }
});

test('explicit intervals, end, arrival and duration survive hour normalization', () => {
  for (const token of ['14hs às 17hs', '14:00hs às 17:00hs', '14h30min às 17h30min']) {
    const actual = parseContractText(input.replace('14hs', token)).extracted;
    assert.equal(actual.horario_inicio, token.includes('30') ? '14:30' : '14:00');
    assert.equal(actual.horario_fim, token.includes('30') ? '17:30' : '17:00');
    assert.equal(actual.horario_chegada, token.includes('30') ? '14:10' : '13:40');
  }
  const explicit = parseContractText(input + '\nHorário de chegada: 13h30min\nHorário fim: 18hs').extracted;
  assert.equal(explicit.horario_inicio, '14:00');
  assert.equal(explicit.horario_chegada, '13:30');
  assert.equal(explicit.horario_fim, '18:00');
  assert.equal(parseContractText(input + '\nDuração: 2 horas').extracted.horario_fim, '16:00');
});

test('commercial descriptions preserve package, quantities and internal punctuation', () => {
  for (const description of [service, 'Pool Party Premium: diversão com 03 recreadores',
    'Recreação Especial com 02 recreadores e brincadeiras', 'Papai Noel Premium com Duende', 'Camarim Kids - pacote Básico']) {
    for (const label of ['Qual o serviço contratado:', 'Qual o serviço contratado?\n', 'Serviço contratado:', '']) {
      const actual = parseContractText(`Nome: Cliente Teste\n${label} ${description} R$ 570,00`).extracted;
      assert.equal(actual.servico_contratado, description, label + description);
      assert.equal(actual.valor_total, 570);
      assert.equal(actual.extras, 'Sem extras');
    }
  }
});

test('commercial label still separates priced extras and composite charges', () => {
  const actual = parseContractText(input.replace(service + ' R$ 570,00', service + ' R$ 570,00 + 1h adicional R$ 80,00 + Escultura em balões R$ 45,00')).extracted;
  assert.equal(actual.servico_contratado, service);
  assert.deepEqual(actual.itens_valores, [
    { descricao: service, valor: 570 },
    { descricao: '1h adicional', valor: 80 },
    { descricao: 'Escultura em balões', valor: 45 },
  ]);
  assert.equal(actual.valor_total, 695);
});

test('end and arrival alone do not supply a start', () => {
  const actual = parseContractText('Nome: Cliente Teste\nChegada: 13h30min\nHorário final: 18hs').extracted;
  assert.equal(actual.horario_inicio, 'Não informado');
  assert.equal(actual.horario_chegada, '13:30');
  assert.equal(actual.horario_fim, '18:00');
});

test('official arrival crosses midnight and explicit arrival takes precedence', () => {
  const midnight = parseContractText(input.replace('14hs', '00:10')).extracted;
  assert.equal(midnight.horario_chegada, '23:50');
  assert.equal(midnight.horario_fim, '03:10');
  const explicit = parseContractText(input + '\nChegada: 13hs').extracted;
  assert.equal(explicit.horario_chegada, '13:00');
});

test('AI strips leading label separators deterministically and matches parser', async (t) => {
  const saved = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = 'synthetic-key';
  t.after(() => { if (saved === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = saved; });
  for (const [prefix, arrival] of [[': ', null], ['Qual o serviço contratado: ', null], ['Serviço contratado: ', null], ['', '13h']]) {
    t.mock.method(global, 'fetch', async () => ({ ok: true, text: async () => JSON.stringify({ output_text: JSON.stringify({
      dados: { nome_contratante: 'Cliente Teste', horario_inicio: '14hs', servico_contratado: prefix + service },
      itens_discriminados: [{ descricao: prefix + service, valor: 570 }],
    }) }) }));
    const actual = await organizeContractTextWithAI({ texto_bruto: input + (arrival ? '\nChegada: ' + arrival : '') });
    assert.equal(actual.dados.servico_contratado, service);
    assert.equal(actual.dados.horario_inicio, '14:00');
    assert.equal(actual.dados.horario_fim, '17:00');
    assert.equal(actual.dados.horario_chegada, arrival ? '13:00' : '13:40');
    assert.equal(actual.dados.valor_total, 570);
    assert.deepEqual(actual.itens_discriminados, [{ descricao: service, valor: 570 }]);
    t.mock.restoreAll();
  }
});

test('AI sanitation preserves internal colon and hyphens without priced source fallback', async (t) => {
  const saved = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = 'synthetic-key';
  t.after(() => { if (saved === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = saved; });
  const description = 'Pool Party Premium: pacote A - com 02 recreadores';
  t.mock.method(global, 'fetch', async () => ({ ok: true, text: async () => JSON.stringify({ output_text: JSON.stringify({
    dados: { nome_contratante: 'Cliente Teste', servico_contratado: ': ' + description },
    itens_discriminados: [{ descricao: 'Qual o serviço contratado: ' + description, valor: null }],
  }) }) }));
  const actual = await organizeContractTextWithAI({ texto_bruto: 'Cliente Teste\n' + description });
  assert.equal(actual.dados.servico_contratado, description);
  assert.equal(actual.itens_discriminados[0].descricao, description);
});
