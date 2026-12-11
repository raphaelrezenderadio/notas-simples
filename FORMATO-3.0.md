# Notas Simples 3.0 — formato dos dados

Este documento é a referência comum do programa Windows e da versão web. Os dois
leem e gravam exatamente estes arquivos. Qualquer mudança aqui exige mudança nos dois.

## Pastas (raiz = pasta do app no OneDrive, `Aplicativos/Notas Simples Restrito`)

| Caminho | Conteúdo |
|---|---|
| `Dados/cofre.nsk` | Cofre: a chave mestra protegida pela senha e pela chave de recuperação |
| `Dados/Notas/<rev>.ns3` | Uma revisão de nota (texto cifrado) |
| `Dados/Estado/<id>.ns3s` | Estado compartilhado da interface (cifrado) |

Pastas da versão 2.x (`Dados/Historico`, `Dados/Textos`, `Lixeira`, `Configuracoes`,
`Importacao`, `Teste`) são removidas pela migração. Preferências que dependem do
aparelho (janela, tamanho da letra) ficam no próprio aparelho, fora do OneDrive.

## Criptografia

- Chave mestra: 64 bytes aleatórios. Bytes 0–31 = chave AES-256 (`encKey`); bytes 32–63 = chave HMAC-SHA256 (`macKey`).
- Cifragem do conteúdo: AES-256-CBC com PKCS#7, IV aleatório de 16 bytes; campo gravado = Base64(IV ‖ cifrado).
- Integridade: HMAC-SHA256 (`macKey`) sobre o texto do arquivo inteiro antes da última linha (cifrar-depois-autenticar). Hex maiúsculo.
- Derivação a partir de senha: PBKDF2-HMAC-SHA256, 600.000 iterações, sal de 16 bytes, saída de 64 bytes (`wrapEnc` = 0–31, `wrapMac` = 32–63).
- Senha → bytes: UTF-8 do texto normalizado em NFC.
- Chave de recuperação: 20 bytes aleatórios em Base32 (RFC 4648, sem `=`), 32 caracteres, exibida em 8 grupos de 4. Na leitura: maiúsculas, sem espaços nem hífens; os bytes derivados são o UTF-8 desses 32 caracteres.
- Embrulho da chave mestra: Base64(IV ‖ AES-CBC(`wrapEnc`, mestra) ‖ HMAC(`wrapMac`, IV ‖ cifrado)). Senha errada = HMAC não confere.

### `Dados/cofre.nsk`

```
NSK1
<iterações>
<sal da senha, Base64>
<mestra embrulhada pela senha, Base64>
<sal da recuperação, Base64>
<mestra embrulhada pela recuperação, Base64>
<verificação: HMAC-SHA256(macKey, "NotasSimples-chave"), hex maiúsculo, 32 primeiros caracteres>
```

## Revisão de nota — `Dados/Notas/<rev>.ns3`

```
NS3
<id da nota: 32 hex minúsculos>
<id da revisão: 32 hex minúsculos, igual ao nome do arquivo>
<id da revisão-mãe ou vazio>
<estado: O (ativa) | D (na lixeira)>
<tempo: ticks .NET em UTC>
<conteúdo: Base64(IV ‖ AES-CBC(JSON))>
<HMAC das 7 linhas acima unidas por \n>
```

JSON cifrado: `{"text": "<texto da nota>", "device": "<nome do aparelho>"}`.

Arquivos nunca são alterados: cada salvamento cria um arquivo novo. Revisões formam
uma árvore por nota.

- **Pontas** (heads): revisões que não são mãe de nenhuma outra.
- **Pontas vivas**: pontas com estado `O`.
- Nota **visível**: tem pelo menos uma ponta viva. Texto exibido = ponta viva mais recente.
- Nota **na lixeira**: nenhuma ponta viva e ao menos uma ponta `D`.
- **Conflito**: duas ou mais pontas vivas. Pontas `D` nunca contam como conflito.

Operações:

| Ação | Gravação |
|---|---|
| Editar | revisão `O` filha da ponta em edição |
| Mover para a lixeira | revisão `D` filha de cada ponta viva |
| Restaurar | revisão `O` filha da ponta `D` mais recente |
| Resolver conflito mantendo A | revisão `D` filha de cada outra ponta viva |
| Juntar versões | revisão `O` filha de A com os dois textos + revisão `D` filha de cada outra ponta viva |
| Excluir definitivamente | apagar todos os arquivos da nota |

## Estado compartilhado — `Dados/Estado/<id>.ns3s`

```
NS3S
<id: 32 hex>
<tempo: ticks .NET em UTC>
<conteúdo: Base64(IV ‖ AES-CBC(JSON))>
<HMAC das 4 linhas acima>
```

JSON: `{"v":1,"order":[ids],"pinned":[ids],"open":[ids],"active":id|null,"cursor":{"<id>":posição}}`.

Vale o registro de maior tempo (a última alteração vence). Notas que não aparecem em
`order` vão para o fim, pela data de criação. Fixadas aparecem primeiro, na ordem de `order`.

## Retenção (30 dias)

`limite = agora − 30 dias`. Ficam:
- toda revisão com tempo ≥ limite;
- toda ponta viva, de qualquer idade.

Todo o resto é apagado, inclusive notas inteiras que estão na lixeira há mais de 30
dias. Estados: ficam os 5 mais recentes; os outros com mais de 1 dia são apagados.
Qualquer aparelho pode aplicar a limpeza (no máximo a cada 12 h); apagar é idempotente.

## Arquivo inválido

Um arquivo ilegível, com HMAC errado ou nome incompatível é **ignorado e listado**
num aviso; nunca interrompe a leitura dos outros e nunca é apagado automaticamente.

## Migração 2.x → 3.0 (feita pelo programa Windows)

1. Cria o cofre (senha + chave de recuperação).
2. Converte cada `Dados/Historico/*.rev` (NS2) em NS3 com os mesmos ids, mãe e tempo; estado `C` vira `O`. Aparelho = "migrado da 2.x".
3. Cria o primeiro estado: ordem e fixação das pontas da 2.x, abas abertas = notas que estavam abertas, nota ativa = última deste PC.
4. Lê de volta tudo o que gravou, decifra e confere com o original.
5. Só então apaga as pastas da 2.x. Antes, guarda uma cópia local (fora do OneDrive) em `%LOCALAPPDATA%\NotasSimples\backup-2x-<data>`, removida automaticamente depois de 30 dias.
