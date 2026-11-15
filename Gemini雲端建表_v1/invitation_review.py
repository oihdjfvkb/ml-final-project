"""Display the approved shared copy and any individual invitation copy."""


def format_invitation_review(invitation):
    def format_copy(title, subject, body):
        return f"{title}\n主旨：{subject}\n內文：\n{body}"

    subject, body = invitation["subject"], invitation["body"]
    sections = [format_copy("共用邀請信", subject, body)]
    for override in invitation.get("recipientOverrides", []):
        sections.append(format_copy(
            "個別邀請信｜" + override["recipient"],
            override.get("subject", subject), override.get("body", body),
        ))
    return "\n\n".join(sections)
