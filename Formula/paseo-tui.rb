class PaseoTui < Formula
  desc "Fast, keyboard-first terminal client for Paseo"
  homepage "https://github.com/vadmbertr/paseo-tui"
  version "0.1.4"
  license "Apache-2.0"

  on_macos do
    on_arm do
      url "https://github.com/vadmbertr/paseo-tui/releases/download/v0.1.4/paseo-tui-darwin-arm64.tar.gz"
      sha256 "af5e2b6884be49d0954ac183738fc1555149405e1167d6121637bcf9f444ea26"
    end
    on_intel do
      url "https://github.com/vadmbertr/paseo-tui/releases/download/v0.1.4/paseo-tui-darwin-x64.tar.gz"
      sha256 "4f0b54bec0c61bba4f2a95f3eb20ea44fde0f26a710104386b660befb206bda5"
    end
  end

  on_linux do
    on_arm do
      url "https://github.com/vadmbertr/paseo-tui/releases/download/v0.1.4/paseo-tui-linux-arm64.tar.gz"
      sha256 "e24ab9ff9828138c9671966ea65dc615ce9d54efc8622aa0fdfe2c4f58f5d945"
    end
    on_intel do
      url "https://github.com/vadmbertr/paseo-tui/releases/download/v0.1.4/paseo-tui-linux-x64.tar.gz"
      sha256 "bf311f737208d612434e95cae0f1958fc2913de8f9981fc09c733decc20e9497"
    end
  end

  def install
    bin.install "paseo-tui"
  end

  test do
    assert_match version.to_s, shell_output("#{bin}/paseo-tui --version")
  end
end
