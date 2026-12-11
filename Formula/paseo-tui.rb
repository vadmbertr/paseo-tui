class PaseoTui < Formula
  desc "Fast, keyboard-first terminal client for Paseo"
  homepage "https://github.com/vadmbertr/paseo-tui"
  version "0.1.1"
  license "Apache-2.0"

  on_macos do
    on_arm do
      url "https://github.com/vadmbertr/paseo-tui/releases/download/v0.1.1/paseo-tui-darwin-arm64.tar.gz"
      sha256 "7aa0080770f9e76b566b49bdef65bdb8660c07324552a493279438c4e4a4c66a"
    end
    on_intel do
      url "https://github.com/vadmbertr/paseo-tui/releases/download/v0.1.1/paseo-tui-darwin-x64.tar.gz"
      sha256 "d56660ed336fc8ef9674fcc1ccdbee2a13b038dbf0a22fc82b19f72b0b42fd72"
    end
  end

  on_linux do
    on_arm do
      url "https://github.com/vadmbertr/paseo-tui/releases/download/v0.1.1/paseo-tui-linux-arm64.tar.gz"
      sha256 "3f6f13221c7df9b7afc4c7660c6e4ade76ee654c84ddda18eb655ca38cdf82bb"
    end
    on_intel do
      url "https://github.com/vadmbertr/paseo-tui/releases/download/v0.1.1/paseo-tui-linux-x64.tar.gz"
      sha256 "0fc1f26eb0dc393ea7d3fcba9bfba1cfba8d8c85031360d729d8b8ed322f5172"
    end
  end

  def install
    bin.install "paseo-tui"
  end

  test do
    assert_match version.to_s, shell_output("#{bin}/paseo-tui --version")
  end
end
