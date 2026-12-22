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
| `/eventos` | Lista de eventos, com `qualidade` ao lado de `dados` | `inicio` e `fim` obrigatórios (inclusivos, `YYYY-MM-DD`). `status` opcional, valor exato de `status_aceite_praca`. |
| `/eventos/:id` | Um evento | ID de `eventos.id`. |
| `/eventos/:id/equipe` | Lista de integrantes | ID de `eventos.id`. Evento existente sem equipe retorna `[]`. |
| `/status` | Resposta direta | `{"ok":true,"service":"gestao-operacional","version":"v1"}`. |

As rotas de dados retornam `{"ok":true,"dados":...}`. As datas e horários representam o calendário civil de `America/Recife`, em `YYYY-MM-DD` e `HH:mm:ss`, sem conversão de fuso. Campos opcionais usam `null`. Eventos sem data utilizável ficam fora das listas por período, são informados em `qualidade` e aparecem com `data: null` no detalhe.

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
    "codigos_operacionais": [],
    "inconsistencias": [],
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

### Completude da consulta (`qualidade`)

Só `GET /eventos` traz `qualidade`, ao lado de `dados`. Ela responde a uma pergunta: **esta lista tem todos os eventos do período e do filtro pedidos?**

| `completude` | Quando | Uso |
| --- | --- | --- |
| `completa` | Nenhum evento ficou de fora. Com `dados: []`, é um vazio legítimo. | Pode sustentar operações que dependem da lista inteira. |
| `indeterminada` | Há eventos cuja data não permite saber se são do período. | Só visualização. |
| `parcial` | **Reservado:** pelo menos um evento comprovadamente do período ficou de fora. | Só visualização. |

**`parcial` não é produzido hoje.** Toda omissão atual vem de uma data inutilizável, e nenhuma delas comprova o período. O estado e `omitidos_no_periodo` existem para que um caso comprovado possa ser informado no futuro sem mudar o contrato. O consumidor já deve tratá-los.

**Precedência:** se um dia houver os dois tipos de omissão, o estado é `parcial`, por ser a afirmação mais forte, e os dois contadores continuam informados. `parcial` não significa que `omitidos_periodo_indeterminado` seja zero.

| Campo | Significado |
| --- | --- |
| `retornados` | Sempre igual ao tamanho de `dados`. |
| `omitidos_no_periodo` | Omitidos comprovadamente do período. Reservado: hoje é sempre `0`. |
| `omitidos_periodo_indeterminado` | Omitidos que podem ou não ser do período. **Não são eventos do período**: o mesmo registro aparece em consultas de períodos diferentes. |
| `registros` | Um item por omissão: `id`, `campo`, `motivo` e `periodo` (`indeterminado`; `no_periodo` é reservado). A quantidade é a soma dos dois contadores. O texto original da data nunca é devolvido. |

Motivos de data, iguais em `registros` e em `inconsistencias`:

| `motivo` | Significado |
| --- | --- |
| `DATA_MULTIPLA` | O texto cita duas ou mais datas. |
| `DATA_AUSENTE` | Vazia. |
| `DATA_NAO_RECONHECIDA` | Outro texto, como dia e mês sem ano. O ano nunca é suposto. |
| `DATA_INVALIDA` | Formato correto, mas a data não existe no calendário, como `31/06/2026`. |

Em todos eles o período é indeterminado, e o evento é informado em **todas** as consultas, qualquer que seja o período. Uma data impossível contém um erro no dia, no mês ou no ano: o mês escrito é uma associação provável, não uma comprovação.

- Eventos, omissões e contadores saem da mesma leitura do banco. O filtro `status` vale para todos.
- Uma falha responde com erro HTTP, sem `dados` e sem `qualidade`. Ausência de `qualidade` significa completude **desconhecida**, nunca completa.
- `status` compara o texto exato. A mesma praça pode ter mais de um texto (`Pendente Recife`, `Recife PE`), e uma lista filtrada por um deles é `completa` só para aquele texto. Para separar por praça, use `regiao.id`.
- `/recreadores` e `/eventos/:id/equipe` não omitem registros por qualidade. Na equipe, confira o tamanho da lista com `qtd_escalados`. Em `/recreadores`, quem tem `ativo: null` só aparece sem o filtro `ativo`.

Consulta fictícia com omissões:

```json
{
  "ok": true,
  "dados": [
    {
      "id": "evt-teste-02",
      "identificador": "EX-002",
      "data": "2026-05-10",
      "hora_inicio": "14:00:00",
      "hora_fim": null,
      "cidade": null,
      "status_aceite_praca": "Recife PE",
      "regiao": { "id": "reg-recife", "nome": "Recife - PE" },
      "regiao_provisoria": false,
      "qtd_recreadores": 2,
      "qtd_escalados": 2,
      "servico": "Serviço Teste",
      "codigos_operacionais": [],
      "inconsistencias": [{ "campo": "hora_fim", "motivo": "HORARIO_INVALIDO" }],
      "revisao": "r1-0000000000000000000000000000000000000000000000000000000000000000"
    }
  ],
  "qualidade": {
    "completude": "indeterminada",
    "retornados": 1,
    "omitidos_no_periodo": 0,
    "omitidos_periodo_indeterminado": 2,
    "registros": [
      { "id": "evt-teste-03", "campo": "data", "motivo": "DATA_INVALIDA", "periodo": "indeterminado" },
      { "id": "evt-teste-04", "campo": "data", "motivo": "DATA_MULTIPLA", "periodo": "indeterminado" }
    ]
  }
}
```

Vazio legítimo:

```json
{
  "ok": true,
  "dados": [],
  "qualidade": {
    "completude": "completa",
    "retornados": 0,
    "omitidos_no_periodo": 0,
    "omitidos_periodo_indeterminado": 0,
    "registros": []
  }
}
```

### Qualidade do evento (`inconsistencias`)

Lista de `{ "campo", "motivo" }` sobre os campos do próprio evento, igual na lista e no detalhe. `[]` significa que nenhuma das verificações abaixo encontrou problema, e não que o evento esteja pronto para uma ação.

É independente da completude: uma consulta `completa` pode trazer eventos com inconsistências, e uma `indeterminada` pode trazer só eventos corretos.

| `campo` | `motivo` | Situação |
| --- | --- | --- |
| `data` | os quatro motivos de data | `data` é `null`. Só no detalhe, pois esses eventos não entram na lista. |
| `hora_inicio`, `hora_fim` | `HORARIO_INVALIDO` | O campo é `null` porque o texto gravado não é um horário. |
| `codigos_operacionais` | `DATA_INCOMPATIVEL` | Código da Noite de Natal em data diferente de 24/12. |

Um horário `null` **sem** inconsistência está ausente no cadastro. Fim menor que o início é legítimo: o evento termina no dia seguinte.

### Classificação operacional (`codigos_operacionais`)

Códigos do catálogo de serviços vinculados ao evento, como serviço principal ou adicional, em ordem alfabética e sem repetição. `[]` quando não há. É a mesma informação que a Agenda usa.

`natal_noite_visita` identifica a modalidade Noite de Natal. Por decisão do gestor, esses eventos continuam disponíveis para consulta, mas **ficam fora de qualquer automação operacional**: grupos, confirmações, mensagens, lembretes e reconciliação.

- O bloqueio depende só da presença do código. Vale com ou sem rota definida e também quando houver `DATA_INCOMPATIVEL` ou data inutilizável.
- Não use a data de 24/12, o nome do serviço nem o termo "Papai Noel" para classificar. Um evento convencional em 24/12 não tem o código.
- Um evento que deveria ser da modalidade, mas ainda não foi classificado na Gestão, vem sem o código. A API não tenta adivinhar. Por isso, a ausência de `natal_noite_visita` não constitui, isoladamente, autorização para executar automações (pendência da futura regra de elegibilidade do Orquestra).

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
- Trocas entre valores que a API devolve como `null` (data ou horário fora do formato) não são percebidas. Um horário que passa de ausente a inválido muda `inconsistencias`, mas não a `revisao`.
- `codigos_operacionais` e `inconsistencias` não entram na assinatura. Incluir ou remover um serviço adicional, inclusive o da Noite de Natal, pode não mudar a `revisao`.
- **`revisao` igual não garante que o evento continue elegível.** Antes de cada execução, leia o evento de novo e reavalie `revisao`, `codigos_operacionais` e `inconsistencias` juntos.
- Um evento excluído some da lista e passa a responder `404`. A Gestão não tem estado "cancelado".
- Evento e equipe são consultas separadas. Para uma leitura coerente, consulte o evento, depois a equipe e o evento de novo, e repita se a `revisao` mudou.
- O prefixo muda quando a composição da assinatura mudar. Nesse caso, refaça a referência em vez de tratar como alteração do evento.

A `revisao` usa apenas IDs e campos operacionais já presentes nesta API. Nenhum dado pessoal entra no cálculo.

### Compatibilidade

`regiao`, `regiao_provisoria`, `revisao`, `codigos_operacionais`, `inconsistencias` e `qualidade` são acréscimos à v1. O leitor do CRM publicado em `69a24e6` já usa os três primeiros, ignora os demais e continua aceitando a resposta, o que é conferido por `tests/orquestraContrato.integration.js`.

**Não ative a integração antes de adequar o CRM.** O `69a24e6` não lê `qualidade`: ele considera completa uma lista com omissões na origem, inclusive vazia.

Orientações para a adequação do consumidor:

1. Trate a lista como completa só com `completude: "completa"`, `retornados` igual ao recebido e nenhum registro recusado pelo próprio leitor. Sem `qualidade` ou com valor desconhecido, considere incompleta.
2. `parcial` e `indeterminada` servem para visualização administrativa, com aviso. Elas impedem operações que dependem da lista inteira, como reconciliar ou concluir que um evento deixou de existir.
3. Uma ação sobre um evento depende de nova leitura e validação dele, e não do estado da lista. Evento com inconsistência em dado usado pela ação não é elegível.
4. `natal_noite_visita` em `codigos_operacionais` impede qualquer automação operacional.
5. Aceite motivos e códigos novos. Um motivo desconhecido deve ser tratado como inconsistência.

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
