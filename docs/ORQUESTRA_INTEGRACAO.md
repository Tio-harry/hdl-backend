# HDL Orquestra — API de integração v1

A Gestão Operacional é a fonte oficial de eventos, Agenda, recreadores, regiões e escalas. Consumidores como o CRM devem consultar esta API e manter o vínculo pelos IDs oficiais. O CRM não deve acessar diretamente o PostgreSQL da Gestão.

## Conexão

- URL base: o backend atende em `/api/integracao/v1`, na porta local do serviço. Um consumidor no mesmo servidor, como o CRM, deve usar o endereço interno `http://127.0.0.1:3001/api/integracao/v1`, sem passar pelo proxy. Um consumidor em outra máquina exigiria HTTPS e uma decisão própria de exposição.
- Envie `Authorization: Bearer <TOKEN_CONFIGURADO>` pelo backend consumidor, pelo endereço interno ou via HTTPS. O serviço lê `HDL_ORQUESTRA_API_TOKEN` na inicialização. Ausência, valor vazio ou formato inválido mantém a integração fechada. Use um token opaco de alta entropia em formato Base64URL, gerado e mantido pelo operador em armazenamento protegido. Configure-o no ambiente privado do serviço `hdl-backend.service` e do futuro backend consumidor. Remova o cabeçalho de logs do proxy e do consumidor. Reinicie o backend apenas na janela de publicação aprovada.
- Depois da publicação autorizada, confira que `GET /status` responde `401` sem credencial e `200` com a credencial, pelo endereço que o consumidor usa. A resposta confirma autenticação e versão. Use uma leitura autorizada de Agenda para verificar a conexão com o banco.
- O namespace aceita `GET` e `HEAD` autenticados. Respostas usam `Cache-Control: no-store`. A versão é definida no caminho e mudanças incompatíveis devem usar um novo prefixo.

## Endpoints e filtros

| GET | Retorno em `dados` | Filtros e comportamento |
| --- | --- | --- |
| `/recreadores` | Lista de recreadores | `regiao` opcional, pelo ID oficial de `regions`. `ativo=true\|false` opcional, pelo estado do cadastro. |
| `/recreadores/:id` | Um recreador | ID de `colaboradores.id`. |
| `/eventos` | Lista de eventos | `inicio` e `fim` obrigatórios (inclusivos, `YYYY-MM-DD`). `status` opcional, valor exato de `status_aceite_praca`. |
| `/eventos/:id` | Um evento | ID de `eventos.id`. |
| `/eventos/:id/equipe` | Lista de integrantes | ID de `eventos.id`. Evento existente sem equipe retorna `[]`. |
| `/status` | Resposta direta | `{"ok":true,"service":"gestao-operacional","version":"v1"}`. |

As rotas de dados retornam `{"ok":true,"dados":...}`. As datas e horários representam o calendário civil de `America/Recife`, em `YYYY-MM-DD` e `HH:mm:ss`, sem conversão de fuso. Campos opcionais usam `null`. Datas legadas inválidas ficam fora das listas por período e aparecem como `null` no detalhe.

## Contrato para o CRM

Objetos sintéticos de exemplo, já com os nomes de campos do contrato:

```json
{
  "recreador": {
    "id": "col-teste-01",
    "nome": "Recreadora Teste",
    "regiao": { "id": "reg-teste", "nome": "Região Teste" },
    "ativo": true
  },
  "evento": {
    "id": "evt-teste-01",
    "identificador": "EX-001",
    "data": "2026-05-01",
    "hora_inicio": "14:00:00",
    "hora_fim": null,
    "cidade": null,
    "status_aceite_praca": "Recife PE",
    "regiao": { "id": "reg-recife", "nome": "Recife - PE" },
    "regiao_provisoria": false,
    "qtd_recreadores": 3,
    "qtd_escalados": 1,
    "servico": "Serviço Teste",
    "revisao": "r1-0000000000000000000000000000000000000000000000000000000000000000"
  },
  "integrante": {
    "recreador_id": "col-teste-01",
    "nome": "Recreadora Teste",
    "regiao": { "id": "reg-teste", "nome": "Região Teste" },
    "funcao": "Recreador",
    "status_aceite": "Pendente"
  }
}
```

Guarde `evento.id` e `recreador.id` como strings opacas. `integrante.recreador_id` corresponde a `recreador.id` e vem de `escala_eventos.colaborador_id`. Use `identificador` para exibição. A região do recreador vem de `colaborador_perfil_equipe.region_id` e pode ser `null`. `ativo` usa o cadastro do colaborador e pode ser `null` em registros legados. `qtd_escalados` conta as linhas atuais da escala, inclusive pendências e recusas, seguindo a contagem da Agenda. `servico` vem do catálogo do serviço principal quando vinculado. `status_aceite_praca` traz o texto da praça como está na Gestão (veja "Região do evento"). O aceite de cada pessoa está em `integrante.status_aceite`.

### Cidade do evento

`cidade` é um município comprovado, no formato `Nome - UF`, ou `null`.

- Origem: `eventos.cidade`. O Gerador de Contratos grava ali o texto completo do local do contrato, igual a `endereco_evento`, e uma edição do contrato grava de novo. A tela da Agenda permite texto livre ("Cidade / Bairro"). Não existe hoje um campo próprio de município.
- Regra: só há valor quando o campo inteiro, sem considerar acentos, maiúsculas e separadores, é um dos municípios que a Gestão reconhece (Recife, Caruaru, João Pessoa, Fortaleza, Natal e São Paulo) acompanhado da UF. A cidade nunca é extraída de dentro de um endereço, e o texto original não é devolvido.
- Limitação: com os registros atuais, o esperado é `null` em todos os eventos. `null` significa "não informado de forma confiável". A Hora do Lazer opera por praças, e não por municípios: para saber onde o evento é atendido, use `regiao`.

### Região do evento (praça operacional)

`regiao` é `{ "id", "nome" }` da praça do evento no cadastro oficial (`regions`), ou `null`. É a mesma praça que a Agenda mostra. As praças em operação são Recife, João Pessoa, Fortaleza, Natal e Caruaru, e cada uma abrange a sua região de atendimento.

- Origem: o nome da praça em `status_aceite_praca`. Apesar do nome do campo, ele não informa aceite. `OK` e `Pendente` são prefixos antigos, que nenhuma tela grava mais, e não mudam a praça: `Pendente Recife`, `OK Recife` e `Recife PE` são Recife.
- Regra: `src/services/pracasService.js`, usada também pelo diagnóstico de praça da equipe. O nome é comparado com o das regiões ativas, com ou sem UF, sem considerar acentos e maiúsculas. `tests/orquestraContrato.integration.js` confere o resultado contra uma cópia da regra da tela da Agenda. Se a Agenda mudar a regra, atualize os dois.
- É `null` quando a praça está vazia, não corresponde a uma região ativa ou corresponde a mais de uma.
- Endereço, `cidade` e região dos recreadores escalados nunca são usados.
- A praça é escolhida por uma pessoa. Todo evento novo nasce com `Pendente Recife`, a praça de maior volume. Para outra praça, o gestor troca a classificação antes de escalar, e a tela passa a oferecer só os recreadores daquela região. Com equipe escalada, a troca fica bloqueada. Escalar, substituir ou remover pessoas não muda a praça.
- Desativar ou renomear uma região afeta a correspondência dos eventos que guardam o nome antigo, na Agenda e aqui.
- `status_aceite_praca` continua com o texto original e o mesmo filtro `status`. Para separar por praça, use `regiao.id`.

### Região possivelmente provisória

`regiao_provisoria` é sempre `true` ou `false`. É `true` somente quando as três condições valem:

1. `status_aceite_praca` ainda é o valor automático `Pendente Recife`;
2. o evento não tem ninguém escalado;
3. `regiao` foi reconhecida.

- É um alerta de que a praça ainda pode mudar. Não prova que ela esteja errada nem que ninguém a conferiu, porque um evento de Recife pode ficar com o valor automático até receber equipe.
- `false` também não é comprovação histórica: indica apenas que as condições acima não valem agora. Se a equipe for toda removida e a praça ainda for a automática, volta a ser `true`.
- `regiao` continua informada, igual à Agenda. Com `true`, evite ações difíceis de desfazer que dependam da praça.
- Se a equipe for de outra região, a API não corrige a praça nem avisa. Vale o que está registrado na Agenda.

### Revisão do evento

`revisao` é uma assinatura do estado operacional: `r1-` seguido de 64 caracteres hexadecimais. Trate como texto opaco e compare apenas por igualdade, para o mesmo evento. Ela é calculada a cada consulta e aparece igual na lista e no detalhe.

| Conceito | Onde está |
| --- | --- |
| Data da última alteração | Não existe na Gestão e não é informada. `eventos` só tem a data de criação, `escala_eventos.updated_at` muda com pagamentos e a exclusão de uma escala não deixa registro. |
| Revisão do estado | `revisao`. Diz se o estado mudou entre duas consultas. Não diz quando, o quê nem quem. |
| Horário da consulta | Definido pelo consumidor. Não representa alteração. |

Muda com: data, horários, `cidade`, `status_aceite_praca`, `regiao`, `regiao_provisoria`, quantidade contratada, serviço principal, inclusão, remoção ou substituição de integrante, função e aceite de cada integrante.

Não muda com: pagamentos, valores, observações, contratante, endereço, `identificador`, e nomes de recreadores, regiões ou serviços corrigidos no cadastro.

Limitações:

- Uma mudança desfeita entre duas consultas não é percebida, pois o estado volta a ser o mesmo.
- Mudança de local não é percebida, porque o endereço fica fora do contrato.
- Trocas entre valores que a API devolve como `null` (data ou horário fora do formato) não são percebidas.
- Um evento excluído some da lista e passa a responder `404`. A Gestão não tem estado "cancelado".
- Evento e equipe são consultas separadas. Para uma leitura coerente, consulte o evento, depois a equipe e o evento de novo, e repita se a `revisao` mudou.
- O prefixo muda quando a composição da assinatura mudar. Nesse caso, refaça a referência em vez de tratar como alteração do evento.

A `revisao` usa apenas IDs e campos operacionais já presentes nesta API. Nenhum dado pessoal entra no cálculo.

### Compatibilidade

`regiao`, `regiao_provisoria` e `revisao` do evento são acréscimos à v1. O leitor do CRM publicado em `989ca8e` ignora campos novos e continua aceitando a resposta, o que é conferido por `tests/orquestraContrato.integration.js`. Para usar os campos, o CRM precisa incluí-los no próprio leitor.

A v1 limita o detalhe do evento aos mesmos campos do resumo. Cadastro do contratante, endereço, observações livres, documentos, contatos, dados bancários e valores ficam fora do contrato.

## Erros

Corpo JSON: `{"ok":false,"erro":"CODIGO"}`.

| HTTP | Código |
| --- | --- |
| 400 | `FILTRO_INVALIDO` ou `REQUISICAO_INVALIDA` |
| 401 | `NAO_AUTENTICADO` |
| 404 | `NAO_ENCONTRADO` |
| 405 | `METODO_NAO_PERMITIDO` |
| 500 | `ERRO_INTERNO` |
