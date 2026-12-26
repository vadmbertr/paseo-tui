class PaseoTui < Formula
  desc "Fast, keyboard-first terminal client for Paseo"
  homepage "https://github.com/vadmbertr/paseo-tui"
  version "0.1.5"
  license "Apache-2.0"

  on_macos do
    on_arm do
      url "https://github.com/vadmbertr/paseo-tui/releases/download/v0.1.5/paseo-tui-darwin-arm64.tar.gz"
      sha256 "8319c8096264d68c19124102d5016abf1d29da6b9e2e25a03e5c462e2aa10a16"
    end
    on_intel do
      url "https://github.com/vadmbertr/paseo-tui/releases/download/v0.1.5/paseo-tui-darwin-x64.tar.gz"
      sha256 "22c1a8d394d2f43716ade506f2a91adbf8c3116a6577c75f6b0cc3bd1c3fcfcc"
    end
  end

  on_linux do
    on_arm do
      url "https://github.com/vadmbertr/paseo-tui/releases/download/v0.1.5/paseo-tui-linux-arm64.tar.gz"
      sha256 "61d8b763053890870a23bdc0a7c30bd52a975b852f572e97e7cf5168c090f622"
    end
    on_intel do
      url "https://github.com/vadmbertr/paseo-tui/releases/download/v0.1.5/paseo-tui-linux-x64.tar.gz"
      sha256 "4bfa6d7875ac384ee54a4c5d4c48b6c55ae182e8537a63d4e6ad5944990683e4"
    end
  end

  def install
    bin.install "paseo-tui"
  end

  test do
    assert_match version.to_s, shell_output("#{bin}/paseo-tui --version")
  end
end
