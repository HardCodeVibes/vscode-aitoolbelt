// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** All addresses of the website, made from package.json: the project can move. Pure. */

export interface Addresses {
  repository: string;
  wiki: string;
  issues: string;
  changelog: string;
  marketplace: string;
  openVsx: string;
  /** Website of the owner of the repository. */
  owner: string;
  /** This website. */
  page: string;
  /** Path of this website, for example "/vscode-aitoolbelt/". */
  base: string;
  /** Smallest version of VS Code, for example "1.150". */
  vscode: string;
}

interface PackageJson {
  name: string;
  publisher: string;
  repository: { url: string };
  engines: { vscode: string };
}

export function addressesOf(packageJson: string): Addresses {
  const pkg = JSON.parse(packageJson) as PackageJson;
  const match = /^(?:git\+)?https:\/\/github\.com\/([\w-]+)\/([\w.-]+?)(?:\.git)?$/.exec(
    pkg.repository.url,
  );
  const [, owner, name] = match ?? [];
  if (owner === undefined || name === undefined) {
    throw new Error(`repository.url in package.json is not on GitHub: ${pkg.repository.url}`);
  }
  const vscode = /^\^(\d+\.\d+)\.\d+$/.exec(pkg.engines.vscode)?.[1];
  if (vscode === undefined) {
    throw new Error(`engines.vscode in package.json is not like "^1.2.3": ${pkg.engines.vscode}`);
  }
  const repository = `https://github.com/${owner}/${name}`;
  const site = `https://${owner.toLowerCase()}.github.io/`;
  return {
    repository,
    wiki: `${repository}/wiki`,
    issues: `${repository}/issues`,
    changelog: `${repository}/blob/main/CHANGELOG.md`,
    marketplace: `https://marketplace.visualstudio.com/items?itemName=${pkg.publisher}.${pkg.name}`,
    openVsx: `https://open-vsx.org/extension/${pkg.publisher}/${pkg.name}`,
    owner: site,
    page: `${site}${name}/`,
    base: `/${name}/`,
    vscode,
  };
}
