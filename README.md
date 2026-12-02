# Middleware NinjaOne -> Zendesk ITAM (gestao de ativos nativa)

A cada `SYNC_CRON` (padrao 15 min) le os dispositivos do NinjaOne e cria/atualiza
os ativos na gestao de ativos (ITAM) da Zendesk, usando `external_id = ninja-{id}`.

- Cria o ativo com o tipo `ZENDESK_ASSET_TYPE` e o status `ZENDESK_STATUS_ON_CREATE`.
- Depois so atualiza o que mudou (status do ciclo de vida fica com o time de TI).
- Liga usuario (por e-mail), organizacao e local da Zendesk quando o nome bate.
- Campo que nao existe no tipo de ativo e ignorado e avisado no log uma vez.

## Mapeamento

| Chave Zendesk | Origem NinjaOne |
|---|---|
| name | displayName / systemName |
| manufacturer, model | system.manufacturer, system.model |
| serial_number | system.serialNumber / biosSerialNumber |
| user | usuario logado -> e-mail -> usuario Zendesk |
| organization | nome da organizacao Ninja = organizacao Zendesk |
| location | nome do local Ninja = local do ITAM |
| last_sync_timestamp | lastContact |
| operating_system, os_version | os.name, os.releaseId / buildNumber |
| ip_address, mac_address | primeiro IPv4, primeiro MAC |
| storage_capacity, free_storage | soma dos volumes (GB) |
| enrollment_status | approvalStatus |
| udid | uid do device |
| encryption_status | BitLocker do volume do sistema |
| managed | sempre "sim" |
| cpu_type, ram_total | processors[0].name, memoria (GB) |
| firmware_version | bios (se o Ninja enviar) |
| last_sign_in_timestamp | logonTime do usuario logado |

Extras (crie no tipo Hardware se quiser): `agent_status`, `last_logged_in_user`,
`device_class`, `ninja_url`, `ninja_organization`.

## Railway

1. Suba esta pasta para um repositorio no GitHub.
2. Railway > New Project > Deploy from GitHub repo.
3. Em Variables, cole as variaveis do `.env.example` preenchidas.
4. Deploy. Nao precisa de dominio/porta: e um worker. Acompanhe em Logs.

Teste local: `npm install && DRY_RUN=true npm run sync:once`.
