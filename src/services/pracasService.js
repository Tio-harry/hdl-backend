// Praça operacional do evento: regra única do backend, igual à da Agenda (frontend, AgendaEventos.jsx).
// A praça é o nome em eventos.status_aceite_praca, escolhido por uma pessoa na tela do evento.
// "OK" e "Pendente" são prefixos antigos que nenhuma tela grava mais: não mudam a praça nem indicam aceite.

// Valor padrão da coluna: todo evento nasce com ele até alguém escolher a praça.
const PRACA_AUTOMATICA = 'Pendente Recife';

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

/** A praça ainda é a automática do evento novo? Não diz se alguém já a conferiu. */
function pracaAindaAutomatica(statusAceitePraca) {
  return normalizarPraca(statusAceitePraca) === normalizarPraca(PRACA_AUTOMATICA);
}

module.exports = { normalizarPraca, nomeDaPraca, regiaoDaPraca, pracaAindaAutomatica };
