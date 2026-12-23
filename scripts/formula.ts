export type FormulaBottle = {
  rootUrl: string;
  sha256: string;
};

export type FormulaParams = {
  version: string;
  url: string;
  sha256: string;
  homepage?: string;
  bottle?: FormulaBottle;
};

const DEFAULT_HOMEPAGE = "https://github.com/akameco/tailrex";

export function renderBrewWrapper(): string {
  return `#!/bin/sh
set -eu
SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
KEG_DIR="$(dirname -- "$SCRIPT_DIR")"
if [ -d "$KEG_DIR/opt/tailrex/libexec" ]; then
  INSTALL_DIR="$KEG_DIR/opt/tailrex/libexec"
  BREW_PREFIX="$KEG_DIR"
elif [ -d "$KEG_DIR/libexec" ]; then
  INSTALL_DIR="$KEG_DIR/libexec"
  BREW_PREFIX="$(dirname -- "$(dirname -- "$(dirname -- "$KEG_DIR")")")"
  if [ -d "$BREW_PREFIX/opt/tailrex/libexec" ]; then
    INSTALL_DIR="$BREW_PREFIX/opt/tailrex/libexec"
  fi
else
  echo "tailrex: libexec not found" >&2
  exit 1
fi
if [ -x "$BREW_PREFIX/opt/bun/bin/bun" ]; then
  BUN_BIN="$BREW_PREFIX/opt/bun/bin/bun"
else
  BUN_BIN="$(command -v bun)"
fi
export TAILREX_INSTALL_DIR="$INSTALL_DIR"
export TAILREX_BUN_BIN="$BUN_BIN"
exec "$BUN_BIN" "$INSTALL_DIR/cli.js" "$@"
`;
}

export function renderFormula(params: FormulaParams): string {
  const homepage = params.homepage ?? DEFAULT_HOMEPAGE;
  const bottleBlock = params.bottle
    ? `
  bottle do
    root_url "${params.bottle.rootUrl}"
    sha256 cellar: :any_skip_relocation, all: "${params.bottle.sha256}"
  end
`
    : "";
  const indentedWrapper = renderBrewWrapper()
    .trimEnd()
    .split("\n")
    .map((line) => `      ${line}`)
    .join("\n");

  return `class Tailrex < Formula
  desc "Use your Mac's Rex terminal sessions from your phone over Tailscale"
  homepage "${homepage}"
  url "${params.url}"
  sha256 "${params.sha256}"
  license "MIT"
${bottleBlock}
  depends_on :macos
  depends_on "bun"

  def install
    libexec.install Dir["*"]
    (bin/"tailrex").write <<~'SH'
${indentedWrapper}
    SH
    (bin/"tailrex").chmod 0755
  end

  def caveats
    <<~EOS
      Run setup to register the LaunchAgent and publish on your tailnet:
        tailrex setup

      After \`brew upgrade tailrex\`, the running server picks up the new version
      automatically within a minute (or run \`tailrex restart\` immediately).
    EOS
  end

  test do
    assert_match version.to_s, shell_output("#{bin}/tailrex --version")
  end
end
`;
}
