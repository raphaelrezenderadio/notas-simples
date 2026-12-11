# Notas Simples 3.0 — versão web

Versão para iPhone e tablet, publicada em `/restrito/`. A página principal só encaminha para ela.

- Login Microsoft pessoal com PKCE, pedindo somente `Files.ReadWrite.AppFolder`: o app enxerga apenas a pasta `Apps/Notas Simples Restrito` do OneDrive.
- Todo o conteúdo é cifrado no aparelho (AES-256-CBC + HMAC-SHA256, chave derivada da senha mestra com PBKDF2-SHA256 de 600.000 iterações). O formato é o mesmo do programa Windows e está descrito em `FORMATO-3.0.md`.
- No aparelho, as notas ficam cifradas no IndexedDB; a chave é guardada como `CryptoKey` não exportável.
- A versão web não cria o cofre: ele é criado pelo programa Windows na primeira instalação.
- Política de segurança de conteúdo (CSP) restrita: scripts só do próprio site; conexões só com o login Microsoft, o Graph e os servidores de download do OneDrive.

O código do programa Windows não é publicado neste repositório.
