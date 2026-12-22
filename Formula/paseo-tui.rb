class PaseoTui < Formula
  desc "Fast, keyboard-first terminal client for Paseo"
  homepage "https://github.com/vadmbertr/paseo-tui"
  version "0.1.3"
  license "Apache-2.0"

  on_macos do
    on_arm do
      url "https://github.com/vadmbertr/paseo-tui/releases/download/v0.1.3/paseo-tui-darwin-arm64.tar.gz"
      sha256 "548b45f58a4f4c87877d4819db82b54a450e41ce4ecaa058a6176dc23eb4d2c0"
    end
    on_intel do
      url "https://github.com/vadmbertr/paseo-tui/releases/download/v0.1.3/paseo-tui-darwin-x64.tar.gz"
      sha256 "d2fe5def8acae6575c665d3888c624a9c4e7ac1b6a397b834a3a9c356282701c"
    end
  end

  on_linux do
    on_arm do
      url "https://github.com/vadmbertr/paseo-tui/releases/download/v0.1.3/paseo-tui-linux-arm64.tar.gz"
      sha256 "6e6937c8e9d709790351753f1e3a78046f674d753f9978920312ece5f67b5ce5"
    end
    on_intel do
      url "https://github.com/vadmbertr/paseo-tui/releases/download/v0.1.3/paseo-tui-linux-x64.tar.gz"
      sha256 "f771eef963f722bc2961680c7be29a21becc795ee63bee53f276585909bc343d"
    end
  end

  def install
    bin.install "paseo-tui"
  end

  test do
    assert_match version.to_s, shell_output("#{bin}/paseo-tui --version")
  end
end
