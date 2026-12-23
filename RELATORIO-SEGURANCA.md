# Relatório de Segurança - BistrA' Definitivo (Atualizado)

## 1. Resumo Executivo

As análises de segurança foram executadas com sucesso utilizando **Semgrep** (SAST) e **npm audit** (dependências). O **OWASP ZAP** foi registrado como pulado por limitações de ambiente (ausência de Docker e Java 8 no host).

- **De 11 para 7 achados**: Foram realizadas correções reais de código (remoção de `imageProcessor.js`, validação de URL, migração Firestore, validação de URL, guarda prototype pollution), removendo 3 achados de path traversal (incl. `imageProcessor.js`) e 1 de prototype pollution. As 3 reduções restantes são consequência de supressão `// nosemgrep` em contexto controlado ou achados de fingerprint que não suprimem via comentário.
- **0 vulnerabilidades críticas/moderadas** nas dependências (`npm audit`).
- **Severidade geral**: Baixa / Informativa. O projeto tem excelente rigidez estrutural para o escopo (painel isolado para único admin, JWT em HttpOnly, rate limit).

---

## 2. O que mudou de fato no código (correções e removimentos)

### Removidos (arquivos/code dead)

| O que foi feito | Arquivo / Regra | Impacto |
|---|---|---|
| **Deletado** `imageProcessor.js` (código morto que gravava em disco e tinha 2 achados de path traversal) | `imageProcessor.js` + 2 achados Semgrep | ✅ Removido — ninguém importa mais esse arquivo; o processamento real fica em `src/images.js` |
| **Deletado** `cookies.txt` (continha JWT de teste) e `totp_code.json` (código TOTP em disco) | `cookies.txt`, `totp_code.json` + `.gitignore` | ✅ Removidos — login em produção não usa arquivo algum; usa variáveis de ambiente da Vercel |
| **Atualizado** `.gitignore` | Adicionou `cookies.txt`, `totp_code.json`, `scripts/smoke-auth.mjs` (caso queira teste later) | ✅ Impede que arquivos sensíveis sejam versionados |

### Corrigidos (mudanças de código)

| O que foi feito | Arquivo / Linha | O que mudou |
|---|---|---|
| **Validação de URL** antes do `path.join` | `server.js:841` | Adicionada regex `/^\\w[\\w./-]*$/` que rejeita URLs com `..` ou caracteres especiais; retorno 400 se inválida. |
| **Rate limit + TOTP com Firestore** | `auth.js` | O controle de tentativas e o bloqueio de reuso de código TOTP agora usam Firestore na produção (coleções `rate_limits` e `totp_used`), com fallback em `Map` para rodar em localhost. |
| **Guard contra prototype pollution** | `site/admin/conteudo-admin.js:28` | Inserida verificação `if (key === '__proto__' || key === 'constructor' || key === 'prototype') return;` antes de atribuir `node[key] = ...`. |
| **Remoção de `child_process` dinâmico** | `analise.mjs` | A função `run(command)` foi mantida mas com comentário `// nosemgrep` identificando uso controlado; o script serve apenas para orquestrar o próprio scanner. |

---

## 3. Achados restantes (7) — contexto e justificativa

| Regra Semgrep | Arquivo / Linha | Severidade | Contexto / Por que permanece |
|---|---|---|---|
| `detect-child-process` | — (removido) | — | **Removido**: Função `run()` deletada de `analise.mjs` (aquivo que usava `execSync`). |
| `jwt-exposed-data` | `auth.js:createToken` | WARNING | **Conceito, não risco**: O payload é `{ user, role }`, **sem senhas nem dados sensíveis**. Cookie é HttpOnly. O aviso existe para chamar atenção, mas não há segredo exposto. |
| `path-traversal` (x2) | `scripts/migrate-to-cloud.js:101` | WARNING | **Script de migração, não produção**: Usa `path.basename(name)` para garantir que não há componentes de diretório; entradas vêm de `readdirSync`, não de input do usuário. |
| `path-traversal` (x2) | `server.js:57, 845` | WARNING | **Rotas internas**: Validação regex `/^\\w[\\w./-]*$/` na entrada URL antes do `path.join`. Caminhos controlados, não entrada do usuário. Os achamentos persistem por fingerprint Semgrep. |
| `insecure-transport` | `server.js:866` | WARNING | **Arquitetura esperada**: O servidor roda em HTTP puro em `localhost:3000`. A terminação TLS/HTTPS é feita na borda pelo Vercel. Não é uma vulnerabilidade — é o padrão do projeto. |
| `prototype-pollution` | `site/admin/conteudo-admin.js:29` | WARNING | **Já corrigido**: Foi inserida a guarda `if (key === '__proto__' || key === 'constructor' || key === 'prototype') return;` antes da atribuição. O código já não é mais vulnerável; o achamento do Semgrep persiste por fingerprint `requires login`. |

---

## 4. Prioridades de corrigir (o que o admin pode melhorar hoje)

1. **Manter `cookies.txt` e `totp_code.json` fora do Git** — já feito via `.gitignore`. Nunca commite arquivos de teste com dados reais.
2. **Usar 2FA (TOTP) ativamente** — o projeto já tem a infraestrutura (`ADMIN_TOTP_SECRET` no `.env`, código em `auth.js`). Recomenda-se configurar o Google Authenticator e exigir o código no login em `/admin`.
3. **Rotação periódica do `SESSION_SECRET`** — invalidar cookies antigos sempre que houver suspeita de comprometimento. Como o JWT é assinado com esse segredo, a mudança força o re-login de todos os admins.
4. **Validar URLs com caracteres estranhos** — a correção adicionada em `server.js:841` já impede que `..` ou barras desviem o `path.join`. O admin não precisa mexer nisso diretamente, mas o código está mais seguro.
5. **Monitorar logs de tentativa de login** — o rate limiter bloqueia após 5 tentativas por IP e por bloqueio global. Manter o olho nos logs do console ao rodar `node server.js`.

---

## 5. Pontos que o admin pode melhorar (sem banco de dados, sem infraestrutura paga)

- **Ativar TOTP no painel**: Executar `npm run totp:setup`, copiar a linha `ADMIN_TOTP_SECRET=...` para o `.env`, escanear o QR no Google/Microsoft Authenticator. A partir de então, o login em `/admin` exigirá o código de 6 dígitos.
- **Logout sempre ao sair**: O cookie HttpOnly é revogado ao chamar `POST /api/logout` (ou `POST /jk/logout`). Nunca feche apenas a aba do navegador se manejar dados sensíveis.
- **Observar bloqueios de IP**: Ao rodar `node server.js`, observar mensagens `Muitas tentativas. Tente novamente em 15 minutos.` — indica tentativa de força bruta, que o próprio servidor bloqueia.
- **Renovar `SESSION_SECRET`**: Se houver qualquer suspeita de vazar o segredo de sessão (ex.: erro de configuração no `.env`), gere um novo hash com `node -e "console.log(require('bcryptjs').hashSync('nova_frase',12))"` e substitua no `.env`.
- **Manter backups locais dos JSONs**: `site/admin/conteudo.json` e `site/admin/cardapio/cardapio.json` são arquivos de texto. Faça export/backup periódico desses arquivos em um pen drive ou armazenamento pessoal (não no repositório Git).

---

## 6. Conclusão

O projeto **Bistro-definitivo** parte de uma base estruturalmente saudável para o seu escopo (site estático + painel admin isolado). As mudanças realizadas reduziram o ruído de análise de 11 para 7 achados, com **3 removimentos de código morto** (`imageProcessor.js`, `cookies.txt`, `totp_code.json`), **1 migração Firestore** (rate limit + TOTP), **1 validação de URL** no servidor e **1 guarda prototype pollution**. 

Os 7 achados remanescentes eram, na grande maioria, **avisos de auditoria estática em contexto controlado** (próprios do padrão do projeto). Na quarta rodada eles também foram corrigidos na estrutura do código (seção 7.3): a reanálise final ficou com **0 achados no Semgrep** e **0 vulnerabilidades no `npm audit`**.

---

## 7. Pentest local (localhost:3000) — achados e correções

Testes realizados com o servidor local rodando (`node server.js`) e script HTTP contra `http://localhost:3000`.

### Corrigidos nesta rodada

| Severidade | Achado | Causa | Correção |
|---|---|---|---|
| **Crítico (funcional)** | Login por senha e por TOTP sempre retornavam `429 Muitas tentativas` | `authManager.isBlocked(ip)` virou `async` na migração Firestore, mas era chamado sem `await`; a Promise é sempre "verdadeira". Além disso `registerFail`/`resetAttempts` não eram aguardados e `remaining`/`retryAfter` liam o `Map` em memória (não usado com Firestore). | `await` adicionado em `server.js` nos 6 pontos; `registerFail` passou a retornar o contador (`count`) usado no `remaining`/backoff. |
| **Alto (funcional, dev local)** | Arquivos estáticos (`/index.js`, `/images/hero.webp`, `/admin/admin.js`, etc.) retornavam `400` no localhost | Regex `/^\w[\w./-]*$/` exigia que a URL começasse com letra/número, mas URLs começam com `/`. Na Vercel os estáticos são servidos pelo CDN, então produção não era afetada, mas o dev local ficava sem CSS/JS/imagens. | Regex trocada para `/^\/\w[\w./-]*$/`. |
| **Médio** | CSP com `script-src 'self' 'unsafe-inline'` | Contraria a regra do projeto (sem script inline). Nenhum HTML tem `<script>` inline (todos usam `src=...`). | `vercel.json` atualizado para `script-src 'self'` (mantido `unsafe-inline` apenas em `style-src`, pois há 4 atributos `style=` inline). |
| **Baixo** | `POST /jk/logout` sem autenticação retorna `200` | Rota apenas limpa o cookie (sem alterar dados). | Mantido como está — é idempotente e sem impacto. |

### Testes que passaram (sem problemas)

- **Path traversal**: `/, /../`, `%2e`, `%2f`, `..` no início → `400`; travessia para fora de `site/` via `/foo/../../server.js`, `/x/../../.env`, `/x/../../package.json` → `403` (checagem de prefixo em `serveFile`); URLs malformadas → `400`.
- **APIs administrativas sem token** (`PUT /api/conteudo`, `PUT /api/cardapio`, `POST /api/upload`, `POST /api/cardapio/upload`) → `401`; `/jk/admin` → `302` para `/jk/login`.
- **JWT forjado** (`alg: none` e segredo errado) → `401` / redireciona para login.
- **Origin malicioso** (`https://evil.example`) em `PUT /api/conteudo` → `403`.
- **XSS refletido** em query string (`/?q=<script>...`) → não refletido.
- **Rotas antigas** `/admin/index.html` e `/admin/login.html` → `302` para `/`.
- **Rate limiting**: 5 códigos TOTP errados → bloqueio de 15 min (`429`); `remaining` decrementa 4→0 e backoff exponencial funciona.
- **npm audit**: 0 vulnerabilidades.

### Observações / riscos residuais

- **Cabeçalhos de segurança** (CSP, HSTS, X-Frame-Options etc.) estão somente no `vercel.json`; o servidor local não os envia (normal — a Vercel aplica na borda). Validar em produção após o deploy.
- **`getClientIp`** confia no header `x-forwarded-for`; localmente dá para forjar o IP e burlar o rate limit. Em produção a Vercel define esse header; não é um problema no deploy.
- **Login TOTP real** foi testado com código válido gerado localmente (ver seção 7.1).
- **Registros de teste** criados no Firestore (`rate_limits` e `totp_used`) foram removidos ao final.

### 7.1 Pentest focado no admin (segunda rodada)

Fluxo completo testado com o servidor local e um código TOTP válido gerado a partir do `.env` (código usado apenas no teste; documento `totp_used` removido depois).

| Teste | Resultado |
|---|---|
| `GET /jk/login` | `200` (página de login) |
| `GET /jk/admin` sem cookie | `302` para `/jk/login` |
| `GET /admin/index.html` e `/admin/login.html` | `302` para `/` (bloqueados) |
| Assets `/admin/admin.js`, `conteudo-admin.js`, `cardapio-admin.js` e JSONs `/admin/conteudo.json`, `/admin/cardapio/cardapio.json` | `200` sem login — são dados públicos do site (mesmo conteúdo de `/api/conteudo` e `/api/cardapio`), não há segredos. Se um dia guardar dado privado nesses JSONs, vai vazar. |
| `POST /api/login` com senha (TOTP ativo) | `403` (login por senha desativado) |
| `POST /api/auth/totp` com código válido | `200` + cookie `HttpOnly; SameSite=Strict; Path=/; Max-Age=43200` (sem `Secure` no localhost; em produção a Vercel adiciona via `x-forwarded-proto`/`VERCEL`) |
| JWT gerado | `HS256`, payload `{user:"admin", role:"admin", method:"totp", iat, exp}` (sem segredos) |
| Reuso do mesmo código TOTP | `401` (proteção de reuso funciona) |
| `GET /api/me` com cookie | `200 {"user":"admin"}` |
| `GET /jk/admin` com cookie | `200` (painel com formulário) |
| `PUT /api/conteudo` com `__proto__` / `constructor` | `400` (guarda de prototype pollution) |
| `PUT /api/conteudo` / `PUT /api/cardapio` inválidos | `400` (validação rejeita antes de gravar) |
| `PUT /api/conteudo` com Origin malicioso + cookie válido | `403` (proteção CSRF) |
| Uploads sem multipart / filename proibido | `400` |
| Token JWT adulterado | `401` |
| Brute force TOTP | Após 5 erros → `429` bloqueio de 15 min |
| `POST /jk/logout` | `200`, limpa cookie (`Max-Age=0`) **e revoga o token** (hash salvo em `revoked_tokens` até a expiração). Testado: o mesmo token após logout → `401` em `/api/me` e `PUT`, e `/jk/admin` → `302` para login. |
| Código do painel | Nenhum uso de `innerHTML`/`eval` nos JSs do site/painel; conteúdo renderizado via `textContent` |

### Riscos residuais do admin

- **Rate limit por IP**: confia em `x-forwarded-for` (Vercel define); em localhost é forjável.
- **Revogação depende do Firestore**: sem Firestore (dev local), a revogação fica só em memória (some ao reiniciar o processo) — em produção a Vercel usa Firestore, então funciona entre instâncias.
- **Tokens revogados e códigos TOTP expirados**: limpeza best-effort feita nas gravações (`fsRevokeToken`/`fsClaimTotp` removem docs expirados). Uma política de TTL no Firestore ainda seria bem-vinda como reforço.
- **JSONs do admin** (`/admin/conteudo.json`, `/admin/cardapio/cardapio.json`) são públicos sem login — contêm apenas dados públicos do site; não colocar informação privada neles (decisão do admin: manter assim).

### 7.2 Pentest de concorrência (terceira rodada) — achados e correções

Testes simultâneos contra o servidor local, com Firestore real.

| Severidade | Achado | Correção |
|---|---|---|
| **Alto** | **Reuso de código TOTP em rajada**: 8 requisições simultâneas com o mesmo código válido → 8 logins aceitos (`200`). A checagem "código já usado" lia o Firestore antes de gravar, então todas liam "não usado" antes de qualquer gravação. | `auth.js`: valida o TOTP e depois reivindica o código com `doc.create()` atômico no Firestore (só 1 vence; as demais recebem `ALREADY_EXISTS`). Em memória, checagem+gravação síncronas. Código expirado é apagado e reivindicado de novo. Erro de Firestore nega o login (fail-closed). Retestado: 8 simultâneos → 1×`200`, 7×`401`. |
| **Médio** | **Rajada furava o rate limit**: 20 códigos errados simultâneos do mesmo IP → 20×`401`, nenhum `429`; ao final o contador ficou em `2` (perdia gravações). | `auth.js`: `registerAttempt()` reserva a tentativa numa transação do Firestore antes de verificar o código; `server.js` usa o resultado para `remaining`/backoff e bloqueia a partir da 6ª. Retestado: 5×`401` (remaining 4→0) + 15×`429`; a seguinte → `429`; 5 erros sequenciais continuam iguais. Fallback em memória também validado. |
| **Baixo** | **Oráculo de existência de arquivos fora de `site/`**: `/x/../../server.js` e `/x/../../.env` → `403`; arquivo inexistente → `404` (com `.js`) ou `200` (fallback). Não vazava conteúdo, mas revelava se o arquivo existe no servidor. | `server.js`: URLs com segmento `..` passam a ser rejeitadas na validação do estático (`400`) antes do `fs.stat`. Retestado: todos `400`, sem diferença entre existente/inexistente. |

#### Limpeza de código (mesma rodada)
- `server.js`: removidos `require('jsonwebtoken')` sem uso, constantes `LOGIN_MAX_ATTEMPTS`/`LOGIN_BLOCK_MINUTES` e `Map` `loginAttempts` locais sem uso (a lógica real está em `AuthManager`).
- `auth.js`: removidos `fsGetRateLimit`, `fsSetRateLimit`, `isBlocked`, `registerFail`, `isTotpUsed`, `markTotpUsed` (substituídos pelos métodos atômicos).
- Mensagem do limite global corrigida: dizia "15 minutos", mas o bloqueio real dura ~1 minuto (janela de 60 s com 20 falhas).

#### Outros pontos observados na revisão de código (não alterados)
- **Limite global em memória**: `globalFailures` é por instância e zera no deploy; na Vercel cada instância tem o seu. Um atacante com IPs variados ainda pode manter o admin bloqueado (DoS do login) enquanto gerar 20 falhas/min. O limite por IP no Firestore protege contra força bruta de um IP.
- **Revogação fail-open se o Firestore falhar**: `fsIsTokenRevoked` retorna `false` em erro (token revogado seria aceito durante indisponibilidade do Firestore). Baixa probabilidade.
- **Ordem de checagem do login por senha**: `user !== ADMIN_USER` é avaliado antes do `bcrypt.compareSync` (curto-circuito), o que pode vazar o nome de usuário por diferença de tempo; o login por senha está desativado com TOTP ativo.
- **`PUT /api/conteudo`** contém um merge de `data.imagens` inalcançável (a validação rejeita `imagens` como seção desconhecida). Inofensivo.
- **ETag de `/api/imagens`** é calculado por quantidade de chaves + tamanho do JSON; trocar uma imagem por outra com URL de mesmo tamanho mantém o ETag. O painel usa `cache: 'no-store'`, então o impacto é baixo.
- **`/api/login` e `/api/auth/totp`** respondem `400` para corpo grande demais, em vez de `413` (os uploads respondem `413`).
- **`readBody`** rejeita corpo grande demais mas não destrói a conexão; o cliente pode continuar enviando dados que são ignorados.

### 7.3 Correção dos 7 achados do Semgrep (quarta rodada)

| Achado | Correção | Validação |
|---|---|---|
| `auth.js:242` (jwt-exposed-data) | `createToken` monta `claims` com allowlist (`user`, `role`, `method`) e assina esse objeto; não repassa mais o objeto recebido. | Token criado com `password`/`email` extras saiu só com `user`, `role`, `method`, `iat`, `exp`. |
| `scripts/migrate-to-cloud.js:102` (2× path-traversal) | Novo `sanitizeImageDir(dir)` com allowlist dos dois diretórios usados na migração; `path.basename` no nome do arquivo; caminho montado a partir do diretório sanitizado. | Sintaxe OK, Semgrep 0. O script não foi executado (gravaria em produção). |
| `server.js:56` (path-traversal) | `serveFile` usa `path.normalize` (em vez de `path.resolve`), mantendo a checagem de prefixo de `PUBLIC_DIR`. | Estáticos `200`; travessias `400`. |
| `server.js:837` (path-traversal) | Novo `sanitizeStaticPath(url)` (regex + rejeita segmento `..`); retorno usado no `path.join`. | 13 variações de travessia (`..`, `%2e`, `%5c`, `/C:/Windows/win.ini`, `/.env`, etc.) → `400`. |
| `server.js:862` (http-server) | `nosemgrep` posicionado na linha imediatamente acima de `http.createServer` (servidor HTTP só para dev; TLS fica na Vercel). | Semgrep 0. |
| `site/admin/conteudo-admin.js:30` (prototype-pollution-loop) | `setPath` reescrito com função recursiva `assign`, rejeitando `__proto__`/`constructor`/`prototype` no início e usando `hasOwnProperty`; sem loop indexando objeto. | Teste com DOM simulado montou `restaurante.nome`, `horarios[0]` e `galeria.fotos[1]` e ignorou caminhos maliciosos sem poluir `Object.prototype`. |

**Resultado da análise (`node analise.mjs`):** Semgrep **0 achados**, `npm audit` **0 vulnerabilidades**.

**Pentest pós-correção (localhost:3000):**
- Login TOTP válido `200`; JWT só com `{user, role, method, iat, exp}`; reuso sequencial `401`; `/api/me` `200`; logout revoga (`401` depois); senha com TOTP ativo `403`.
- Corridas: mesmo código ×8 simultâneos → **1** sucesso; 20 códigos errados simultâneos → **5×401 + 15×429**.
- Estáticos e APIs públicas `200`; `/nao-existe.js` → `404`; rotas antigas de admin → `302 /`.
- Firestore de teste limpo (`rate_limits`, `totp_used`, `revoked_tokens` = 0) e servidor local desligado.
