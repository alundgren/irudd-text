import type { DirectoryEntryKind } from "./directory-reader.ts";

const MAX_KEPT_LISTINGS = 16;
const LISTING_LIFETIME_MS = 60_000;

export interface ListedEntry {
  readonly name: string;
  readonly kind: DirectoryEntryKind;
  readonly isSymlink: boolean;
}

export interface DirectoryListing {
  readonly id: string;
  readonly rootPath: string;
  readonly entries: readonly ListedEntry[];
}

interface KeptListing {
  readonly listing: DirectoryListing;
  readonly expiry: NodeJS.Timeout;
}

export class RecentListings {
  private readonly kept = new Map<string, KeptListing>();

  find(listingId: string, rootPath: string): DirectoryListing | undefined {
    const listing = this.kept.get(listingId)?.listing;
    return listing?.rootPath === rootPath ? listing : undefined;
  }

  keep(listing: DirectoryListing): void {
    this.forget(listing.id);
    const expiry = setTimeout(() => this.forget(listing.id), LISTING_LIFETIME_MS);
    expiry.unref();
    this.kept.set(listing.id, { listing, expiry });
    while (this.kept.size > MAX_KEPT_LISTINGS) {
      this.forget(this.kept.keys().next().value!);
    }
  }

  forget(listingId: string): void {
    clearTimeout(this.kept.get(listingId)?.expiry);
    this.kept.delete(listingId);
  }

  clear(): void {
    for (const listingId of this.kept.keys()) {
      this.forget(listingId);
    }
  }
}
