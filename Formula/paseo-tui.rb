class PaseoTui < Formula
  desc "Fast, keyboard-first terminal client for Paseo"
  homepage "https://github.com/vadmbertr/paseo-tui"
  version "1.1.0"
  license "Apache-2.0"

  on_macos do
    on_arm do
      url "https://github.com/vadmbertr/paseo-tui/releases/download/v1.1.0/paseo-tui-darwin-arm64.tar.gz"
      sha256 "f092cac73d2ce56c0e34d78358569e8817ffdb160870e02db1af495d7da113e1"
    end
    on_intel do
      url "https://github.com/vadmbertr/paseo-tui/releases/download/v1.1.0/paseo-tui-darwin-x64.tar.gz"
      sha256 "9cc30a3d00a20390b4ebb3eebbe981432acee987fcd68bd88cd8082bb713d927"
    end
  end

  on_linux do
    on_arm do
      url "https://github.com/vadmbertr/paseo-tui/releases/download/v1.1.0/paseo-tui-linux-arm64.tar.gz"
      sha256 "ea377896bf2c1f545d2481ea651ce081a9c352259d547e357110f2c7a31de46b"
    end
    on_intel do
      url "https://github.com/vadmbertr/paseo-tui/releases/download/v1.1.0/paseo-tui-linux-x64.tar.gz"
      sha256 "eae31e5a3b7550186f7ebf4b1658874b15a9fec5037f2f92be5597ee3da9750b"
    end
  end

  def install
    bin.install "paseo-tui"
  end

  test do
    assert_match version.to_s, shell_output("#{bin}/paseo-tui --version")
  end
end
