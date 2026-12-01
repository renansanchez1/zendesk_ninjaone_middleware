# Middleware NinjaOne → Zendesk ITAM

Polling a cada 5 minutos na API pública do NinjaOne que coleta inventário e status dos
dispositivos (incluindo software, usuário logado e organização) e faz upsert na gestão
de ativos (objeto personalizado) da Zendesk.

## O que ele puxa do NinjaOne

| Dado | Endpoint |
|---|---|
| Dispositivos + status + SO + hardware + último usuário | `GET /v2/devices-detailed` |
| Organizações (para traduzir o ID em nome) | `GET /v2/organizations` |
| Inventário de software (software/licenças) | `GET /v2/queries/software` |
| Usuário logado no momento | `GET /v2/queries/logged-on-users` |

Autenticação: OAuth 2.0 **client_credentials** no endpoint
`https://{instancia}.ninjarmm.com/ws/oauth/token`, scope `monitoring` (somente leitura).
O token dura ~1h e é cacheado/renovado automaticamente.

## Setup

1. Instale as dependências:
   ```
   npm install
   ```

2. Crie o app de API no NinjaOne em **Administration → Apps → API Clients**:
   - Application Platform: **API Services (machine-to-machine)**
   - Grant type: **Client Credentials**
   - Scope: **Monitoring**
   - Copie o Client ID e o Client Secret.

3. No Zendesk, crie (ou identifique) o **objeto personalizado** do ativo na gestão de
   ativos e crie os campos abaixo (tipo texto, exceto onde indicado). A `key` de cada
   campo precisa bater com o mapper (`src/mapper.js`):

   | Campo (key) | Tipo | Conteúdo |
   |---|---|---|
   | `ninja_device_id` | Texto | ID do dispositivo no Ninja |
   | `hostname` | Texto | Nome/DNS da máquina |
   | `status` | Texto/Lista | online / offline |
   | `last_contact` | Data | Último contato |
   | `device_class` | Texto | Tipo (workstation, server...) |
   | `manufacturer` | Texto | Fabricante |
   | `model` | Texto | Modelo |
   | `serial_number` | Texto | Número de série |
   | `operating_system` | Texto | Sistema operacional |
   | `os_version` | Texto | Build/versão do SO |
   | `ip_address` | Texto | IP principal |
   | `organization` | Texto | Organização/cliente |
   | `current_user` | Texto | Usuário logado / último logado |
   | `software_count` | Número | Qtd. de softwares instalados |
   | `software_summary` | Texto (multi) | Primeiros softwares da lista |

   Anote a **key do objeto** (ex.: `asset`) para o `.env`.

4. Copie `.env.example` para `.env` e preencha as credenciais:
   ```
   cp .env.example .env
   ```

5. Teste uma rodada única (sem agendar):
   ```
   npm run sync:once
   ```

6. Suba em modo contínuo (polling a cada 5 min):
   ```
   npm start
   ```

## Como funciona o upsert

Cada ativo usa `external_id = ninja-{deviceId}`. O middleware procura o registro por
esse external_id; se existir, dá PATCH; se não, cria. Assim o mesmo dispositivo nunca
duplica e o status fica sempre atualizado.

## Ajuste de intervalo

O intervalo é controlado por `SYNC_CRON` no `.env` (padrão `*/5 * * * *`). Se um ciclo
demorar mais que o intervalo, o próximo tick é pulado para não sobrepor.

## Notas para a POC

- **Licenças**: a API pública do Ninja não tem um endpoint dedicado de licenças; o
  inventário de software (`/v2/queries/software`) é a fonte mais próxima e já traz nome,
  publisher e versão de cada aplicativo. Para a demo, o middleware grava a contagem e um
  resumo no ativo. Se o cliente quiser cada software como registro próprio, dá pra criar
  um segundo objeto personalizado "Software" relacionado ao ativo.
- **Login/logout**: `logged-on-users` dá quem está logado agora; o device já traz o
  último usuário logado. Para histórico de login/logout em tempo real, o caminho é
  webhook/activities do Ninja (fora do escopo deste polling).
- Para produção, trocar os logs de console por um logger e tratar paginação muito grande
  com concorrência limitada nos upserts do Zendesk.
