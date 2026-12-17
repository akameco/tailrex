export type FormulaParams = {
  version: string;
  url: string;
  sha256: string;
  homepage?: string;
};

const DEFAULT_HOMEPAGE = "https://github.com/akameco/rex-web";

export function renderFormula(params: FormulaParams): string {
  const homepage = params.homepage ?? DEFAULT_HOMEPAGE;
  return `class RexWeb < Formula
  desc "Use your Mac's Rex terminal sessions from your phone over Tailscale"
  homepage "${homepage}"
  url "${params.url}"
  sha256 "${params.sha256}"
  license "MIT"

  depends_on :macos
  depends_on "bun"

  def install
    libexec.install Dir["*"]
    (bin/"rex-web").write <<~SH
      #!/bin/sh
      export REX_WEB_INSTALL_DIR="#{opt_libexec}"
      export REX_WEB_BUN_BIN="#{Formula["bun"].opt_bin}/bun"
      exec "#{Formula["bun"].opt_bin}/bun" "#{opt_libexec}/cli.js" "$@"
    SH
    (bin/"rex-web").chmod 0755
  end

  def caveats
    <<~EOS
      Run setup to register the LaunchAgent and publish on your tailnet:
        rex-web setup

      After \`brew upgrade rex-web\`, the running server picks up the new version
      automatically within a minute (or run \`rex-web restart\` immediately).
    EOS
  end

  test do
    assert_match version.to_s, shell_output("#{bin}/rex-web --version")
  end
end
`;
}
