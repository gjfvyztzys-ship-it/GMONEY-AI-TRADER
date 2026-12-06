# GMONEY V26.1 no Google Drive

O Apps Script consulta o endpoint privado da GMONEY V26 em modo simulado. Ele atualiza arquivos JSON e CSV por período a cada hora e recupera os períodos fechados que já existem na API, em lotes. Os relatórios usam o calendário de Brasília, com a semana começando na segunda-feira. O cron do Worker continua a cada cinco minutos.

## Instalação na conta Google

1. Abra o projeto GMONEY existente no [Apps Script](https://script.google.com/home). Mantenha somente você como editor.
2. No editor, cole o conteúdo de `Code.gs`. Crie outro arquivo de script chamado `Modelo` e cole `Modelo.gs`. Em **Configurações do projeto**, habilite a exibição de `appsscript.json` e substitua o conteúdo pelo manifesto deste diretório. Ele ativa o serviço avançado **Drive API v3**. Em um projeto Google Cloud padrão, habilite também a API Drive no console desse projeto.
3. Em **Configurações do projeto → Propriedades do script**, crie `GMONEY_READ_TOKEN` com o valor do segredo dedicado `V26_REPORT_TOKEN` do Worker. Assim que esse segredo estiver configurado, a rota V26 deixa de aceitar `MONITOR_READ_TOKEN`. Insira o valor diretamente nessa configuração. O script mantém o projeto e a pasta acessíveis somente ao proprietário.
4. No seletor de funções, execute `testarIntegracaoGmoney` e autorize o Google. Confira no registro de execução a mensagem de sucesso com o link da pasta. O teste lê a API real, escreve `GMONEY/AI TRADER/Controle/teste-integracao.json` e relê o arquivo privado.
5. Execute `instalarGmoney` para criar o gatilho horário e iniciar a primeira sincronização. Use **Acionadores** e **Execuções** no editor para confirmar o agendamento e as próximas execuções.

O consentimento do Google inclui acesso aos arquivos e pastas gerenciados por este script (`drive.file`), conexão HTTPS com a API GMONEY (`script.external_request`) e criação do gatilho horário (`script.scriptapp`). A execução usa a conta que autorizou o gatilho. O script cria sua própria pasta `GMONEY` na raiz do Meu Drive. A verificação de permissões exige um único proprietário nos itens gerenciados.

## Arquivos

```text
GMONEY/
  AI TRADER/
    Diario/
    Semanal/
    Mensal/
    Acumulado/
    Controle/
  FOREX/
    Diario/
    Semanal/
    Mensal/
    Acumulado/
    Controle/
```

Cada período recebe arquivos JSON e CSV e uma planilha Google Sheets com nomes estáveis. A planilha é gerada a partir do CSV usando o serviço Drive v3 já autorizado. A pasta `Controle` guarda o progresso das consultas e permite retomar a paginação sem contar o mesmo resultado duas vezes. O JSON consolidado pode ser anexado ao ChatGPT ou selecionado pelo app Google Drive, quando a conta oferecer o recurso. A estrutura Forex fica pronta para uma futura fonte autorizada.

O acumulado consulta o histórico disponível desde 03/12/2026 em Brasília. O JSON inclui pendências observadas na banca principal e no livro experimental, além dos resumos experimentais originais cujo envio diário tem recibo confirmado no KV. Confirmações de lote não identificam todos os sinais individuais enviados.

Uma execução faz até nove consultas à API privada. O histórico existente pode levar vários ciclos para aparecer por completo. O Apps Script escolhe o horário exato do gatilho. A exportação depende das cotas e do espaço gratuitos vigentes.

[Testes](./export.test.mjs) · [Serviço avançado do Drive](https://developers.google.com/apps-script/advanced/drive) · [Cotas do Apps Script](https://developers.google.com/apps-script/guides/services/quotas)
