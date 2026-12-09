import { useTerminalDimensions } from "@opentui/react";
import type { ReactNode } from "react";
import { useTheme } from "../../theme/theme";

export interface OverlayRegion {
  left: number;
  width: number;
  height?: number;
}

/** Centered modal frame on a solid surface (opaque even in transparent mode). */
export function Overlay(props: {
  title: string;
  width?: number;
  height?: number;
  footer?: string;
  region?: OverlayRegion;
  verticalAlign?: "third" | "center";
  children: ReactNode;
}) {
  const t = useTheme();
  const dims = useTerminalDimensions();
  const regionLeft = props.region?.left ?? 0;
  const regionWidth = props.region?.width ?? dims.width;
  const regionHeight = props.region?.height ?? dims.height;
  const width = Math.max(4, Math.min(props.width ?? 70, regionWidth - 4));
  const height = Math.max(4, Math.min(props.height ?? 20, regionHeight - 2));
  const divisor = props.verticalAlign === "center" ? 2 : 3;
  return (
    <box
      position="absolute"
      left={regionLeft + Math.max(0, Math.floor((regionWidth - width) / 2))}
      top={Math.max(0, Math.floor((regionHeight - height) / divisor))}
      width={width}
      height={height}
      zIndex={100}
      border
      borderStyle="rounded"
      borderColor={t.accent}
      backgroundColor={t.overlay}
      title={` ${props.title} `}
      titleColor={t.accent}
      bottomTitle={props.footer ? ` ${props.footer} ` : undefined}
      bottomTitleAlignment="right"
      paddingLeft={1}
      paddingRight={1}
      flexDirection="column"
    >
      {props.children}
    </box>
  );
}

/** Inner width of an Overlay of the given width inside `regionWidth` (border + padding). */
export const overlayInner = (width: number, regionWidth: number) => Math.max(4, Math.min(width, regionWidth - 4)) - 4;
