class PaseoTui < Formula
  desc "Fast, keyboard-first terminal client for Paseo"
  homepage "https://github.com/vadmbertr/paseo-tui"
  version "0.1.2"
  license "Apache-2.0"

  on_macos do
    on_arm do
      url "https://github.com/vadmbertr/paseo-tui/releases/download/v0.1.2/paseo-tui-darwin-arm64.tar.gz"
      sha256 "d43c325391952387e4abae6b9a14d7f859c391bf7eb115eb71cf3e1bf4246b5d"
    end
    on_intel do
      url "https://github.com/vadmbertr/paseo-tui/releases/download/v0.1.2/paseo-tui-darwin-x64.tar.gz"
      sha256 "e0900277abddb31e0e88c3ec06db6cba63adfa93ee754f91532d60a5fe68de8e"
    end
  end

  on_linux do
    on_arm do
      url "https://github.com/vadmbertr/paseo-tui/releases/download/v0.1.2/paseo-tui-linux-arm64.tar.gz"
      sha256 "c4522f559decbd36671cf179515b8446a3a71ea113b807cbd5111f357b2c5634"
    end
    on_intel do
      url "https://github.com/vadmbertr/paseo-tui/releases/download/v0.1.2/paseo-tui-linux-x64.tar.gz"
      sha256 "c3d1017e87944f9fa243167d49c2d8c5c2bc074a8eca6bd91d32ce6d714568d1"
    end
  end

  def install
    bin.install "paseo-tui"
  end

  test do
    assert_match version.to_s, shell_output("#{bin}/paseo-tui --version")
  end
end
