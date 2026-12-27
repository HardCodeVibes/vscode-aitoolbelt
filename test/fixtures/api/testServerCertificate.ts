// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// ONLY FOR TESTS. This key is public and protects nothing. The certificate is self-signed, for 127.0.0.1
// and localhost, and valid for 100 years. Made with "openssl req -x509 -newkey ec -nodes".

export const TEST_ONLY_KEY = `-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgtBExhw/XXMLdgMwQ
6vHjc/A2oZj4lS6zMaYYhslX0WihRANCAATscTQ6bfwro/yVAZp14FRU0R96cEzn
NqlYQrf8ils7TyUaFksfIGop0GTJWbiDLWxKF98HgY+yq0QqBXdKiA0I
-----END PRIVATE KEY-----
`;

export const TEST_ONLY_CERTIFICATE = `-----BEGIN CERTIFICATE-----
MIIBszCCAVmgAwIBAgIUWLC1+1ILLN144MjVMd2v08dQhI0wCgYIKoZIzj0EAwIw
IDEeMBwGA1UEAwwVQUkgVG9vbEJlbHQgdGVzdCBvbmx5MCAXDTI2MTIyNjIwMDkz
N1oYDzIxMjYxMjAyMjAwOTM3WjAgMR4wHAYDVQQDDBVBSSBUb29sQmVsdCB0ZXN0
IG9ubHkwWTATBgcqhkjOPQIBBggqhkjOPQMBBwNCAATscTQ6bfwro/yVAZp14FRU
0R96cEznNqlYQrf8ils7TyUaFksfIGop0GTJWbiDLWxKF98HgY+yq0QqBXdKiA0I
o28wbTAdBgNVHQ4EFgQU/OB/aOHUXTp2wOxQwNFYENK16RAwHwYDVR0jBBgwFoAU
/OB/aOHUXTp2wOxQwNFYENK16RAwDwYDVR0TAQH/BAUwAwEB/zAaBgNVHREEEzAR
hwR/AAABgglsb2NhbGhvc3QwCgYIKoZIzj0EAwIDSAAwRQIhAJVRxVRTU9mlPmhM
PLwGnf/0C+ayGxiRbRayQUeY1hnfAiAyVNoSkE3KOGifCr+3AlI/lCt7S1yalWw1
5aN46dxkgQ==
-----END CERTIFICATE-----
`;
