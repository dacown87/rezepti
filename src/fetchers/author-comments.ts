interface YtDlpComment {
  text?: string;
  author?: string;
  author_is_uploader?: boolean;
}

/**
 * Comments the creator wrote under their own post, longest first: that is where
 * "recipe in the comments" lives. Other people's comments are never used, they
 * hold no recipe and must not be sent to the AI provider.
 */
export function pickAuthorComments(info: { channel?: string; comments?: YtDlpComment[] }): string[] {
  return (info.comments ?? [])
    .filter((c) => c.author_is_uploader || (Boolean(info.channel) && c.author === info.channel))
    .map((c) => c.text?.trim() ?? "")
    .filter((text) => text.length > 50)
    .sort((a, b) => b.length - a.length)
    .slice(0, 3);
}
