// CÓPIA CONGELADA do leitor publicado no CRM HDL (commit 69a24e6, backend/src/services/orquestra/gestaoContract.js).
// Não edite: ela prova que a API continua legível pelo consumidor em produção. Atualize só quando o CRM publicar outra versão.
// Contrato v1 da Gestão (hdl-backend/docs/ORQUESTRA_INTEGRACAO.md, commit 4570bad): confere cada campo e devolve só o que o CRM conhece.
// Campo novo na Gestão é ignorado; campo conhecido ausente ou com formato errado recusa o REGISTRO. Nada é corrigido por suposição.
class GestaoContractError extends Error {
  constructor(field, reason) { super("GESTAO_CONTRACT_INVALID"); this.field = field; this.reason = reason; } // só o NOME do campo e o motivo, nunca o valor
}
// O pacote veio certo, mas nenhum registro pôde ser aproveitado. `validation` diz quantos e por quê.
class GestaoRecordsError extends Error {
  constructor(validation) { super("GESTAO_RECORD_INVALID"); this.validation = validation; }
}
const fail = (field, reason = "INVALID") => { throw new GestaoContractError(field, reason); };
const refuse = (value, field) => fail(field, value === undefined ? "MISSING" : "INVALID");

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
// "." e ".." seriam resolvidos como caminho pela URL e cairiam em outra rota.
const isId = (value) => typeof value === "string" && value.trim() !== "" && value.length <= 200 && value !== "." && value !== ".." && !/[\u0000-\u001f\u007f]/.test(value) && value.isWellFormed();
const id = (value, field) => (isId(value) ? value : refuse(value, field));
const text = (value, field) => (typeof value === "string" && value.trim() ? value : refuse(value, field));
const optionalText = (value, field) => (value === null || typeof value === "string" ? value : refuse(value, field));
const count = (value, field) => (Number.isInteger(value) ? (value >= 0 ? value : fail(field, "NEGATIVE")) : refuse(value, field));

function civilDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T00:00:00Z`); // UTC só para conferir o calendário; não há conversão de fuso
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? value : null;
}
const optionalTime = (value, field) => (value === null || (typeof value === "string" && /^([01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(value)) ? value : refuse(value, field));

function regiao(value) {
  if (value === null) return null;
  if (!isObject(value)) refuse(value, "regiao");
  return { id: text(value.id, "regiao.id"), nome: text(value.nome, "regiao.nome") };
}

function recreador(value) {
  if (!isObject(value)) refuse(value, "registro");
  if (value.ativo !== null && typeof value.ativo !== "boolean") refuse(value.ativo, "ativo");
  return { id: id(value.id, "id"), nome: text(value.nome, "nome"), regiao: regiao(value.regiao), ativo: value.ativo };
}

function evento(value) {
  if (!isObject(value)) refuse(value, "registro");
  const item = {
    id: id(value.id, "id"), // única chave estável; `identificador` pode ser reutilizado pela Gestão
    identificador: optionalText(value.identificador, "identificador"),
    data: value.data === null ? null : civilDate(value.data) || refuse(value.data, "data"),
    horaInicio: optionalTime(value.hora_inicio, "hora_inicio"),
    horaFim: optionalTime(value.hora_fim, "hora_fim"),
    cidade: optionalText(value.cidade, "cidade"), // município comprovado ou null; nunca endereço (desde 6e3cf4d)
    statusAceitePraca: optionalText(value.status_aceite_praca, "status_aceite_praca"), // texto da praça; NÃO informa aceite
    regiao: regiao(value.regiao),
    regiaoProvisoria: typeof value.regiao_provisoria === "boolean" ? value.regiao_provisoria : refuse(value.regiao_provisoria, "regiao_provisoria"),
    regiaoSituacao: null,
    qtdRecreadores: value.qtd_recreadores === null ? null : count(value.qtd_recreadores, "qtd_recreadores"),
    qtdEscalados: count(value.qtd_escalados, "qtd_escalados"),
    servico: optionalText(value.servico, "servico"),
    // Assinatura do estado lido: comparar só por igualdade, no mesmo evento. O número do prefixo pode mudar na Gestão.
    revisao: typeof value.revisao === "string" && /^r\d+-[0-9a-f]{64}$/.test(value.revisao) ? value.revisao : refuse(value.revisao, "revisao"),
  };
  // Combinações que o contrato exclui. A região vem sempre da Gestão: nunca é deduzida de praça, endereço ou equipe.
  if (item.regiao && !item.statusAceitePraca?.trim()) fail("regiao", "INCONSISTENT");
  if (item.regiaoProvisoria && (!item.regiao || item.qtdEscalados > 0)) fail("regiao_provisoria", "INCONSISTENT");
  // "registrada" = é a praça que está na Agenda. O contrato não comprova que alguém a conferiu, por isso não se chama "confirmada".
  item.regiaoSituacao = !item.regiao ? "indisponivel" : item.regiaoProvisoria ? "provisoria" : "registrada";
  return item;
}

// Listagem por período: a Gestão só devolve eventos com data válida e dentro do intervalo pedido.
const eventoNoPeriodo = (inicio, fim) => (value) => {
  const item = evento(value);
  return item.data && item.data >= inicio && item.data <= fim ? item : fail("data", "OUT_OF_RANGE");
};

function integrante(value) {
  if (!isObject(value)) refuse(value, "registro");
  return {
    recreadorId: id(value.recreador_id, "recreador_id"),
    nome: optionalText(value.nome, "nome"),
    regiao: regiao(value.regiao),
    funcao: optionalText(value.funcao, "funcao"),
    statusAceite: optionalText(value.status_aceite, "status_aceite"),
  };
}

// Só um ID com cara de ID pode aparecer em log ou diagnóstico; texto livre poderia ser um nome.
const safeId = (value) => (typeof value === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(value) ? value : null);
const rejection = (raw, position, error) => ({ position, id: safeId(raw?.id), field: error.field, reason: error.reason });
const report = (completeness, received, accepted, rejections) => ({ completeness, received, accepted, rejected: rejections.length, rejections });

function check(parse, records) {
  const items = [], rejections = [], seen = new Map();
  for (const raw of records) if (isId(raw?.id)) seen.set(raw.id, (seen.get(raw.id) || 0) + 1);
  records.forEach((raw, position) => {
    try {
      if (seen.get(raw?.id) > 1) fail("id", "DUPLICATE"); // não há como saber qual vale: nenhum é usado
      items.push(parse(raw));
    } catch (error) {
      if (!(error instanceof GestaoContractError)) throw error;
      rejections.push(rejection(raw, position, error));
    }
  });
  return { items, rejections };
}

/** Lista com isolamento por registro: "complete" ou "partial". Havendo registros e nenhum válido, é erro, nunca lista vazia. */
const list = (parse) => (value) => {
  if (!Array.isArray(value)) fail("dados");
  const { items, rejections } = check(parse, value);
  if (rejections.length && !items.length) throw new GestaoRecordsError(report("invalid", value.length, 0, rejections));
  return { ...report(rejections.length ? "partial" : "complete", value.length, items.length, rejections), items };
};

/** Lista que só serve inteira (equipe): um registro inválido recusa todos. */
const wholeList = (parse) => (value) => {
  if (!Array.isArray(value)) fail("dados");
  const { items, rejections } = check(parse, value);
  if (rejections.length) throw new GestaoRecordsError(report("invalid", value.length, 0, rejections));
  return items;
};

/** Um registro, que precisa ser o pedido. */
const one = (parse, expectedId) => (value) => {
  if (!isObject(value)) fail("dados");
  try {
    const item = parse(value);
    return item.id === expectedId ? item : fail("id", "MISMATCH");
  } catch (error) {
    if (!(error instanceof GestaoContractError)) throw error;
    throw new GestaoRecordsError(report("invalid", 1, 0, [rejection(value, 0, error)]));
  }
};

/** Motivos agrupados, para log e diagnóstico. */
function summarizeRejections(rejections) {
  const groups = new Map();
  for (const { field, reason } of rejections) {
    const key = `${field} ${reason}`;
    if (!groups.has(key)) groups.set(key, { field, reason, count: 0 });
    groups.get(key).count += 1;
  }
  return [...groups.values()];
}

module.exports = { GestaoContractError, GestaoRecordsError, civilDate, evento, eventoNoPeriodo, integrante, isId, isObject, list, one, recreador, summarizeRejections, wholeList };
