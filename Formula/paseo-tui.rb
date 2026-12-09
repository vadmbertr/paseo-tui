class PaseoTui < Formula
  desc "Fast, keyboard-first terminal client for Paseo"
  homepage "https://github.com/vadmbertr/paseo-tui"
  version "0.1.0"
  license "Apache-2.0"

  on_macos do
    on_arm do
      url "https://github.com/vadmbertr/paseo-tui/releases/download/v0.1.0/paseo-tui-darwin-arm64.tar.gz"
      sha256 "7d6232606a7aa98a156c418430210a178e45c46eec868f9391682e6a4977adfa"
    end
    on_intel do
      url "https://github.com/vadmbertr/paseo-tui/releases/download/v0.1.0/paseo-tui-darwin-x64.tar.gz"
      sha256 "dd0b571032252137373abd75f493b710a0fb08f00b1621031ca78c2ba78f4408"
    end
  end

  on_linux do
    on_arm do
      url "https://github.com/vadmbertr/paseo-tui/releases/download/v0.1.0/paseo-tui-linux-arm64.tar.gz"
      sha256 "fdf4e803cdc055df993739a56323ae6f85e7962fe89030ec0621d3e779424b16"
    end
    on_intel do
      url "https://github.com/vadmbertr/paseo-tui/releases/download/v0.1.0/paseo-tui-linux-x64.tar.gz"
      sha256 "6bc8691eeed2b21f94e1e62ff33de2cffd9f83ac9b3ff5a55184f9f49e7512cb"
    end
  end

  def install
    bin.install "paseo-tui"
  end

  test do
    assert_match version.to_s, shell_output("#{bin}/paseo-tui --version")
  end
end
