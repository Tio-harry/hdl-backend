const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { parseContractText } = require('../src/services/contractTextParser');
const { organizeContractTextWithAI } = require('../src/services/aiContractOrganizerService');

const fixture = readFileSync(path.join(__dirname, 'contract-parser-cases/ex13-pool-party-hs/entrada.txt'), 'utf8');
const cases = [
  ['default 14hs', fixture, ['13:40', '14:00', '17:00']],
  ['default 15h30', fixture.replace('14hs', '15h30'), ['15:10', '15:30', '18:30']],
  ['explicit interval', fixture.replace('14hs', '14h às 18h'), ['13:40', '14:00', '18:00']],
  ['explicit duration', fixture + '\nDuração: 2 horas', ['13:40', '14:00', '16:00']],
  ['explicit arrival', fixture + '\nChegada: 13hs', ['13:00', '14:00', '17:00']],
  ['midnight', fixture.replace('14hs', '23h'), ['22:40', '23:00', '02:00']],
  ['absent start', fixture.replace('• Horário que inicia: 14hs\n', ''), ['', '', '']],
  ['invalid hour', fixture.replace('14hs', '25hs'), ['', '', '']],
  ['invalid minutes', fixture.replace('14hs', '14h99'), ['', '', '']],
  ['explicit end beats duration', fixture + '\nDuração: 2 horas\nHorário fim: 18h', ['13:40', '14:00', '18:00']],
  ['interval beats duration', fixture.replace('14hs', '14h às 18h') + '\nDuração: 2 horas', ['13:40', '14:00', '18:00']],
];
for (const description of ['Visita Noite de Natal', 'Visita Noite de Natal com Papai Noel', 'Visita Noite-de-Natal Papai Noel e Duende']) {
  const source = fixture.replace('Pool Party Básico com 02 recreadores', description);
  cases.push([description, source, ['13:40', '14:00', '14:20']]);
  cases.push([description + ' explicit duration', source + '\nDuração: 2 horas', ['13:40', '14:00', '16:00']]);
  cases.push([description + ' explicit end', source + '\nHorário fim: 18h', ['13:40', '14:00', '18:00']]);
}
for (const description of ['Papai Noel', 'Papai Noel com Duende', 'Recreação de Natal', 'Vídeo do Papai Noel']) {
  cases.push([description + ' does not trigger Christmas visit rule',
    fixture.replace('Pool Party Básico com 02 recreadores', description), ['13:40', '14:00', '17:00']]);
}

for (const mode of ['parser', 'AI']) {
  for (const [name, source, expected] of cases) {
    test(`${mode}: ${name}`, async (t) => {
      let actual;
      if (mode === 'parser') {
        actual = parseContractText(source).extracted;
      } else {
        process.env.OPENAI_API_KEY = 'synthetic-test-key';
        t.after(() => { delete process.env.OPENAI_API_KEY; });
        const parsed = parseContractText(source).extracted;
        t.mock.method(global, 'fetch', async () => ({ ok: true, text: async () => JSON.stringify({ output_text: JSON.stringify({
          dados: { ...parsed, horario_inicio: expected[1] || '14:00', horario_fim: '21:00', horario_chegada: '12:00' },
        }) }) }));
        actual = (await organizeContractTextWithAI({ texto_bruto: source })).dados;
      }
      const schedule = ['horario_chegada', 'horario_inicio', 'horario_fim'].map((field) =>
        actual[field] === 'Não informado' ? '' : actual[field]);
      assert.deepEqual(schedule, expected);
      assert.equal(actual.valor_total, 570);
      if (source === fixture) {
        assert.equal(actual.servico_contratado, 'Pool Party Básico com 02 recreadores');
        assert.equal(actual.extras, 'Sem extras');
      }
    });
  }
}
