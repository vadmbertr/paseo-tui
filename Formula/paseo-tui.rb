class PaseoTui < Formula
  desc "Fast, keyboard-first terminal client for Paseo"
  homepage "https://github.com/vadmbertr/paseo-tui"
  version "1.0.0"
  license "Apache-2.0"

  on_macos do
    on_arm do
      url "https://github.com/vadmbertr/paseo-tui/releases/download/v1.0.0/paseo-tui-darwin-arm64.tar.gz"
      sha256 "b6bc589230e1b18ff8e7b992be9b7676592e953cb9c0e4daa5ab67ce407122d5"
    end
    on_intel do
      url "https://github.com/vadmbertr/paseo-tui/releases/download/v1.0.0/paseo-tui-darwin-x64.tar.gz"
      sha256 "1ac5a54e8f59bb975767aec8bbf6657594576a26f29dede10751554dc936ea37"
    end
  end

  on_linux do
    on_arm do
      url "https://github.com/vadmbertr/paseo-tui/releases/download/v1.0.0/paseo-tui-linux-arm64.tar.gz"
      sha256 "4cc5cdc0aceaec37fdb10c0b1c900d2782eaf450f49b0333ef74e94fb2dc7706"
    end
    on_intel do
      url "https://github.com/vadmbertr/paseo-tui/releases/download/v1.0.0/paseo-tui-linux-x64.tar.gz"
      sha256 "a4d139acb6267cd0e6e6771b0e4b6f5fa6cf15188c77a1218a6bc9aa9ec5b790"
    end
  end

  def install
    bin.install "paseo-tui"
  end

  test do
    assert_match version.to_s, shell_output("#{bin}/paseo-tui --version")
  end
end
