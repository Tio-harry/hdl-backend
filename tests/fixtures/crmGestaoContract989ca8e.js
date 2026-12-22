// CÓPIA CONGELADA do leitor publicado no CRM HDL (commit 989ca8e, backend/src/services/orquestra/gestaoContract.js).
// Não edite: ela prova que a API continua legível pelo consumidor em produção. Atualize só quando o CRM publicar outra versão.
// Contrato v1 da Gestão (hdl-backend/docs/ORQUESTRA_INTEGRACAO.md): confere cada campo e devolve só o que o CRM conhece.
// Campo novo na Gestão é ignorado; campo conhecido com formato errado invalida a resposta inteira (nunca exibir dado duvidoso).
class GestaoContractError extends Error {
  constructor(field) { super("GESTAO_CONTRACT_INVALID"); this.field = field; } // só o NOME do campo, nunca o valor
}
const fail = (field) => { throw new GestaoContractError(field); };

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const text = (value, field) => (typeof value === "string" && value.trim() ? value : fail(field));
const optionalText = (value, field) => (value === null ? null : typeof value === "string" ? value : fail(field));
const count = (value, field) => (Number.isInteger(value) && value >= 0 ? value : fail(field));

function civilDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T00:00:00Z`); // UTC só para conferir o calendário; não há conversão de fuso
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? value : null;
}
const optionalTime = (value, field) => (value === null ? null : typeof value === "string" && /^([01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(value) ? value : fail(field));

function regiao(value) {
  if (value === null) return null;
  if (!isObject(value)) fail("regiao");
  return { id: text(value.id, "regiao.id"), nome: text(value.nome, "regiao.nome") };
}

function recreador(value) {
  if (!isObject(value)) fail("recreador");
  if (value.ativo !== null && typeof value.ativo !== "boolean") fail("ativo");
  return { id: text(value.id, "id"), nome: text(value.nome, "nome"), regiao: regiao(value.regiao), ativo: value.ativo };
}

function evento(value) {
  if (!isObject(value)) fail("evento");
  return {
    id: text(value.id, "id"), // única chave estável; `identificador` pode ser reutilizado pela Gestão
    identificador: optionalText(value.identificador, "identificador"),
    data: value.data === null ? null : civilDate(value.data) || fail("data"),
    horaInicio: optionalTime(value.hora_inicio, "hora_inicio"),
    horaFim: optionalTime(value.hora_fim, "hora_fim"),
    // ATENÇÃO: hoje a Gestão envia aqui o endereço do contrato. Tratar como dado pessoal: nunca registrar em log.
    cidade: optionalText(value.cidade, "cidade"),
    statusAceitePraca: optionalText(value.status_aceite_praca, "status_aceite_praca"),
    qtdRecreadores: value.qtd_recreadores === null ? null : count(value.qtd_recreadores, "qtd_recreadores"),
    qtdEscalados: count(value.qtd_escalados, "qtd_escalados"),
    servico: optionalText(value.servico, "servico"),
  };
}

function integrante(value) {
  if (!isObject(value)) fail("integrante");
  return {
    recreadorId: text(value.recreador_id, "recreador_id"),
    nome: optionalText(value.nome, "nome"),
    regiao: regiao(value.regiao),
    funcao: optionalText(value.funcao, "funcao"),
    statusAceite: optionalText(value.status_aceite, "status_aceite"),
  };
}

const list = (parse) => (value) => (Array.isArray(value) ? value.map(parse) : fail("dados"));

module.exports = { GestaoContractError, civilDate, evento, integrante, isObject, list, recreador };
