// CÓPIA CONGELADA da regra de praça da Agenda (frontend da Gestão, commit 2721246, src/pages/AgendaEventos.jsx).
// Prova que a API classifica como a tela. Não edite aqui: atualize só quando a Agenda mudar a regra.
function labelRegiaoAgenda(regiao) {
  const nome = regiao?.nome_regiao ?? regiao?.nome ?? regiao?.name ?? regiao?.titulo;
  if (nome != null && String(nome).trim()) return String(nome).trim();
  return '';
}

function nomePracaAgenda(regiao) {
  const nome = labelRegiaoAgenda(regiao);
  if (!nome) return '';
  const comUfSemHifen = nome.replace(/\s*-\s*([A-Z]{2})$/i, ' $1').trim();
  if (comUfSemHifen) return comUfSemHifen;
  const sigla = regiao?.sigla_regiao != null ? String(regiao.sigla_regiao).trim().toUpperCase() : '';
  if (sigla && !new RegExp(`\\b${sigla}$`, 'i').test(nome)) return `${nome} ${sigla}`.trim();
  return nome;
}

function nomeCidadePracaAgenda(regiao) {
  return labelRegiaoAgenda(regiao).replace(/\s*-\s*[A-Z]{2}$/i, '').trim();
}

function normalizePracaAgenda(value) {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ');
}

function extractPracaNomeAgenda(statusValue) {
  const text = String(statusValue ?? '').trim();
  if (!text) return '';
  const match = text.match(/^(OK|Pendente)\s+(.+)$/i);
  if (match?.[2]) return String(match[2]).trim();
  return text;
}

function eventoPracaNormalizada(statusValue, regioes) {
  const nomeExtraido = normalizePracaAgenda(extractPracaNomeAgenda(statusValue));
  if (!nomeExtraido) return '';
  const regiao = (regioes || []).find((item) => {
    const candidatos = [nomePracaAgenda(item), labelRegiaoAgenda(item), nomeCidadePracaAgenda(item)];
    return candidatos.some((candidato) => normalizePracaAgenda(candidato) === nomeExtraido);
  });
  return regiao ? nomePracaAgenda(regiao) : extractPracaNomeAgenda(statusValue);
}

// Mesmo filtro do useMemo regioesAtivasAgenda.
const regioesAtivasAgenda = (regioes) => regioes
  .filter((regiao) => regiao?.ativa !== false && regiao?.ativa !== 0 && String(regiao?.ativa ?? '').toLowerCase() !== 'false')
  .sort((a, b) => nomePracaAgenda(a).localeCompare(nomePracaAgenda(b), 'pt-BR'));

module.exports = { eventoPracaNormalizada, nomePracaAgenda, regioesAtivasAgenda };
