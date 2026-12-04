# GMONEY AI TRADER · V24.4 Monitoramento Inteligente

A V24.4 consulta os registros simulados da V24.3 no Worker existente. As estratégias, critérios de entrada e liquidação, saldos, cron e processamento do Telegram permanecem os mesmos. O Worker mantém as chaves e o namespace KV `AUDIT` existentes.

- [Painel privado de monitoramento](https://gmoney-ai-trader.pages.dev/monitoring/)
- [API de status](https://gmoney-ia-worker.ttg498pwp2.workers.dev/api/status)
- [Esquema OpenAPI para GPT Actions](monitoring/chatgpt-openapi.json)

## Ativação no Cloudflare pelo iPhone

1. No Safari, entre em [Cloudflare → Workers & Pages](https://dash.cloudflare.com/) e abra o Worker existente **gmoney-ia-worker**. Se necessário, use **Solicitar Site para Computador**. Não crie outro Worker ou namespace.
2. Em **Settings → Variables and Secrets → Add**, selecione **Secret** e adicione `MONITOR_READ_TOKEN`. Use uma senha aleatória de 32 a 128 caracteres, apenas letras, dígitos, `_` ou `-`. Guarde-a num gerenciador de senhas. No computador, uma opção é `openssl rand -hex 32`. Pelo iPhone, use o gerador de um gerenciador que permita definir tamanho e alfabeto. Preserve todos os segredos existentes, especialmente os do Telegram. Salve e aplique o segredo ao ambiente de produção.
3. Confira **Settings → Builds** do mesmo Worker. Se o repositório estiver conectado, selecione a produção da branch `main` e reexecute o build/confirmar o deploy do commit V24.4. Se não estiver conectado, use **Connect**, autorize apenas o repositório `gjfvyztzys-ship-it/GMONEY-AI-TRADER`, selecione `main`, diretório raiz `cloud-monitor`, sem comando de build adicional e comando de deploy `npx wrangler@4 deploy`. Confira se o nome permanece `gmoney-ia-worker` e se o binding `AUDIT` aponta para o mesmo KV. [Conectar um Worker existente](https://developers.cloudflare.com/workers/ci-cd/builds/#connect-an-existing-worker)
4. No projeto **gmoney-ai-trader** do Pages, confirme que o deploy da `main` serve os arquivos do repositório, incluindo `/monitoring/`. Se houver integração de Git, reexecute o deploy desse commit. Abra o painel, informe o token e consulte **Principal** e **Laboratórios** separadamente. O token fica apenas na memória da aba. Feche a aba ou use **Encerrar consulta** ao terminar.
5. Confirme que `/api/status` retorna HTTP 401 sem token depois de configurado, e usa a versão V24.4 com um token válido. Compare um dia conhecido com o Telegram. Após a próxima janela normal, confira a atualização do Worker e o próximo aviso esperado do bot. Se for preciso recuperar a versão anterior, use **Deployments → Rollback** no mesmo Worker e preserve `AUDIT`.

O projeto permanece no plano gratuito. A consulta observa até 32 lotes do diário por resposta, até 31 dias por intervalo e limite aproximado de 12 solicitações por minuto por classe de rota, por localidade Cloudflare. O limite de cada resposta não garante que a franquia diária da conta esteja livre. Evite polling e acompanhe os contadores de leituras/listagens do KV. O monitor usa as gravações existentes do ciclo e do diário, sem chamar APIs de mercado ou Telegram ao consultar. [Limites do Workers KV](https://developers.cloudflare.com/kv/platform/limits/) · [Rate Limiting](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/)

## API de leitura

Todas as rotas requerem `Authorization: Bearer <token>`. Elas aceitam GET e retornam JSON por padrão. Use `format=csv` para exportar. O token não deve ser colocado em URL, frontend, código, chat ou repositório. Para impedir atalhos públicos, `/status`, `/v24/status` e a rota antiga de auditoria também exigem autenticação.

| Caminho | Conteúdo |
| --- | --- |
| `/api/status` | Última coleta, falhas, janelas perdidas, fontes e saldos de cada banca |
| `/api/results` | Operações e falhas observadas, com identificadores estáveis e campos conhecidos |
| `/api/summary` | Totais e métricas, por laboratório quando aplicável |
| `/api/ranking` | Comparação descritiva por ativo e período |
| `/api/daily` | Recorte diário com desempenho, falhas e snapshots de saldo disponíveis |
| `/api/weekly` | Recorte dos últimos sete dias por padrão, com a mesma informação do diário |

As rotas históricas aceitam `from=AAAA-MM-DD`, `to=AAAA-MM-DD`, `asset=BTC/USD`, `minutes=5|10|15`, `scope=principal|lab|legacy`, `pageSize=1..32` e `cursor`. O escopo padrão é `principal`. A data segue a liquidação em Brasília, ou a entrada quando a liquidação não foi registrada. A consulta inclui as datas inicial e final. Valores monetários são centavos de BRL. Preços permanecem na moeda cotada do ativo. Resultados legados sem valor financeiro ou liquidação registrada continuam com campos nulos.

Quando `nextCursor` vier preenchido, repita os mesmos filtros com esse cursor até obter `null`. No CSV, o próximo cursor vem no cabeçalho `X-Next-Cursor`. `complete` indica que a resposta cobre todo o recorte em uma só página. Para resumir múltiplas páginas, reúna os registros de `/api/results`, deduplique por ID e recalcule. O painel acumula as páginas carregadas antes de recalcular a seleção. Ausência de registros ou campos em branco só indica que não há informação recuperável no recorte. O painel mostra até 500 registros mais recentes e exporta todos os registros carregados.

A taxa de acerto usa vitórias e derrotas, sem empates. A expectativa inclui todas as liquidações com valor conhecido, inclusive empates. O profit factor é lucro bruto dividido pela perda bruta e fica indefinido quando não há perdas registradas. O drawdown do recorte segue a trajetória do P&L acumulado observado; o status mostra o drawdown histórico da banca quando disponível. Não some bancas de laboratórios. Modalidades da mesma oportunidade e ativos correlacionados não dão evidências independentes. O número de dias observados é descritivo, e o ranking não aprova estratégias.

O painel usa o histórico principal e legado já existente e os resultados arquivados nos diários dos laboratórios. Liquidações de diário sem timestamp compatível com o próprio lote não são inferidas. Os snapshots históricos de saldo e o registro ampliado de falhas passam a existir após a V24.4, quando os respectivos ciclos forem anotados. O histórico legível depende do que foi gravado em `AUDIT`; nem perdas de coleta antigas, nem preços de saída faltantes são reconstruídos. Os diários brutos seguem acessíveis pela rota autenticada de auditoria.

## Consultar pelo ChatGPT

O ChatGPT desta conversa não ganha acesso às rotas privadas por receber um link. Para habilitar consultas, use um **GPT privado com Action**, se seu plano/workspace permitir a criação. No iPhone use o **Safari na versão web** do ChatGPT e, se necessário, solicite o site para computador. O app móvel permite usar GPTs existentes, mas a criação e edição são feitas na web. [Criar ou editar GPTs](https://help.openai.com/en/articles/8554397-creating-and-editing-gpts) · [Configurar GPT Actions](https://help.openai.com/en/articles/9442513-configuring-actions-in-gpts)

1. No [editor de GPTs](https://chatgpt.com/gpts/editor), crie um GPT e mantenha a visibilidade em **Somente eu**.
2. Em **Configurar → Actions**, crie uma Action e importe o [esquema OpenAPI](monitoring/chatgpt-openapi.json). Configure **Authentication → API Key → Bearer** e informe o `MONITOR_READ_TOKEN` somente no campo seguro de autenticação.
3. Nas instruções do GPT, peça para consultar banca principal e laboratórios separadamente, seguir cursores, sinalizar histórico incompleto, usar horários de Brasília e comparar rentabilidade, expectativa, perdas e amostras observadas. Para classificação, nunca usar apenas acerto.
4. Use **Test** na ação `getWorkerStatus` e confirme versão e data. Depois teste `getTradeResults` e `getWeeklyReport` com um intervalo conhecido. Compare as contagens com o painel. Sem uma resposta autenticada na prévia do GPT, a integração ainda está pendente.

## Testes locais

Execute `node --test cloud-monitor/*.test.mjs`. O CI também verifica a sintaxe do painel e empacota o Worker com Wrangler em modo dry-run, sem publicar ou acessar os segredos.
