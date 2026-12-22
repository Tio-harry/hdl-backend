// Praça operacional do evento: regra única do backend, igual à da Agenda (frontend, AgendaEventos.jsx).
// A praça é o nome em eventos.status_aceite_praca. "OK" e "Pendente" falam do aceite e não mudam a praça.

function normalizarPraca(value) {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function nomeDaPraca(statusAceitePraca) {
  const bruto = String(statusAceitePraca ?? '').trim().replace(/\s+/g, ' ');
  return bruto.replace(/^(OK|Pendente)\s+/i, '').trim();
}

/** Região oficial ativa com o nome da praça, com ou sem UF; null se nenhuma ou mais de uma corresponder. */
function regiaoDaPraca(statusAceitePraca, regioes) {
  const praca = normalizarPraca(nomeDaPraca(statusAceitePraca));
  if (!praca) return null;
  const encontradas = regioes.filter(({ nome, ativa }) => ativa !== false &&
    [nome, String(nome ?? '').replace(/\s*-\s*[A-Z]{2}\s*$/i, '')].some((item) => normalizarPraca(item) === praca));
  return encontradas.length === 1 ? encontradas[0] : null;
}

module.exports = { normalizarPraca, nomeDaPraca, regiaoDaPraca };
