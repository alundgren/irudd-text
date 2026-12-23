export const MAX_NATIVE_HEIGHT_PX = 8_000_000;
export const EDGE_ZONE_PX = 64_000;

const NATIVE_POSITION_TOLERANCE_PX = 1;

function clamp(value: number, highest: number): number {
  return Math.max(0, Math.min(highest, value));
}

export class ScrollSpace {
  private contentHeight = 0;
  private viewportHeight = 0;
  private contentScrollTop = 0;
  private nativeScrollTop = 0;

  get nativeHeight(): number {
    return Math.min(this.contentHeight, MAX_NATIVE_HEIGHT_PX);
  }

  get contentTop(): number {
    return this.contentScrollTop;
  }

  get nativeTop(): number {
    return this.nativeScrollTop;
  }

  resize(contentHeight: number, viewportHeight: number): void {
    if (contentHeight === this.contentHeight && viewportHeight === this.viewportHeight) {
      return;
    }
    this.contentHeight = contentHeight;
    this.viewportHeight = viewportHeight;
    this.scrollTo(this.contentScrollTop);
  }

  scrollTo(contentTop: number): void {
    this.contentScrollTop = clamp(contentTop, this.highestContentTop);
    this.nativeScrollTop = this.toNative(this.contentScrollTop);
  }

  acceptRoundedNativeTop(nativeTop: number): void {
    this.nativeScrollTop = nativeTop;
  }

  followNativeScroll(nativeTop: number): boolean {
    const movement = nativeTop - this.nativeScrollTop;
    if (movement === 0) {
      return false;
    }
    this.nativeScrollTop = nativeTop;
    if (nativeTop <= 0) {
      this.contentScrollTop = 0;
      return true;
    }
    if (nativeTop >= this.highestNativeTop) {
      this.contentScrollTop = this.highestContentTop;
      return true;
    }
    const isSmallMovement = Math.abs(movement) <= this.viewportHeight;
    this.contentScrollTop =
      this.isScaled && isSmallMovement
        ? clamp(this.contentScrollTop + movement, this.highestContentTop)
        : this.toContent(nativeTop);
    return true;
  }

  realignNativeTop(): boolean {
    const alignedTop = this.toNative(this.contentScrollTop);
    if (Math.abs(alignedTop - this.nativeScrollTop) <= NATIVE_POSITION_TOLERANCE_PX) {
      return false;
    }
    this.nativeScrollTop = alignedTop;
    return true;
  }

  private get isScaled(): boolean {
    return this.contentHeight > MAX_NATIVE_HEIGHT_PX;
  }

  private get highestContentTop(): number {
    return Math.max(0, this.contentHeight - this.viewportHeight);
  }

  private get highestNativeTop(): number {
    return Math.max(0, this.nativeHeight - this.viewportHeight);
  }

  private get contentPerNativePixel(): number {
    return (this.highestContentTop - 2 * EDGE_ZONE_PX) / (this.highestNativeTop - 2 * EDGE_ZONE_PX);
  }

  private toContent(nativeTop: number): number {
    const fromEnd = this.highestNativeTop - nativeTop;
    if (!this.isScaled || nativeTop <= EDGE_ZONE_PX) {
      return clamp(nativeTop, this.highestContentTop);
    }
    if (fromEnd <= EDGE_ZONE_PX) {
      return clamp(this.highestContentTop - fromEnd, this.highestContentTop);
    }
    return EDGE_ZONE_PX + (nativeTop - EDGE_ZONE_PX) * this.contentPerNativePixel;
  }

  private toNative(contentTop: number): number {
    const fromEnd = this.highestContentTop - contentTop;
    if (!this.isScaled || contentTop <= EDGE_ZONE_PX) {
      return contentTop;
    }
    if (fromEnd <= EDGE_ZONE_PX) {
      return this.highestNativeTop - fromEnd;
    }
    return EDGE_ZONE_PX + (contentTop - EDGE_ZONE_PX) / this.contentPerNativePixel;
  }
}
