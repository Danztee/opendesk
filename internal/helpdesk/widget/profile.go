package widget

import (
	"context"
	"strings"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/useopendesk/opendesk/internal/domain"
)

// FieldPrefix starts the key of a custom field the host page may set: a contact field from a
// signed-in visitor's identify, a ticket field on the visitor's own chats. The workspace opts a
// field in by naming it so, and a field without the prefix is never written from the widget.
const FieldPrefix = "widget_"

// syncProfile applies what a verified session carries beyond who the user is: a link to the
// company the user belongs to, when the workspace already has it, and the opted-in contact
// fields. Nothing here creates or changes a company, and a value that does not fit is
// skipped, so one bad attribute never keeps a visitor from the chat.
func syncProfile(ctx context.Context, tx pgx.Tx, wid, contactID uuid.UUID, company *widgetCompany, fields map[string]any) error {
	changed := false
	if company != nil {
		linked, err := linkCompany(ctx, tx, wid, contactID, company.ID)
		if err != nil {
			return err
		}
		changed = changed || linked
	}
	if len(fields) > 0 {
		set, err := setFields(ctx, tx, wid, contactID, fields)
		if err != nil {
			return err
		}
		changed = changed || set
	}
	if changed {
		return publishContact(ctx, tx, wid, contactID, "contact.updated")
	}
	return nil
}

// linkCompany points the contact at the workspace's company whose external_id is the host
// product's account id. The user_hash covers only user_id, so the page's company id is a
// claim, not a proof: it links only to a company the workspace gave that id, and an unknown
// id links nothing.
func linkCompany(ctx context.Context, tx pgx.Tx, wid, contactID uuid.UUID, externalID string) (bool, error) {
	externalID = strings.TrimSpace(externalID)
	if externalID == "" {
		return false, nil
	}
	tag, err := tx.Exec(ctx, `UPDATE contacts c SET company_id = co.id, updated_at = now()
		FROM companies co
		WHERE c.workspace_id = $1 AND c.id = $2 AND co.workspace_id = $1 AND co.external_id = $3
			AND c.company_id IS DISTINCT FROM co.id`, wid, contactID, externalID)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() > 0, nil
}

// setFields writes the opted-in contact fields the visitor's page sent and reports whether any changed.
func setFields(ctx context.Context, tx pgx.Tx, wid, contactID uuid.UUID, in map[string]any) (bool, error) {
	defs, err := domain.LoadFieldDefs(ctx, tx, wid, domain.FieldEntityContact)
	if err != nil {
		return false, err
	}
	patch := pageFields(defs, in)
	if len(patch) == 0 {
		return false, nil
	}
	var cur map[string]any
	if err := tx.QueryRow(ctx, `SELECT fields FROM contacts WHERE workspace_id = $1 AND id = $2`, wid, contactID).Scan(&cur); err != nil {
		return false, err
	}
	next, changes, err := domain.MergeFields(defs, cur, patch, nil)
	if err != nil || len(changes) == 0 {
		return false, err
	}
	_, err = tx.Exec(ctx, `UPDATE contacts SET fields = $3, updated_at = now() WHERE workspace_id = $1 AND id = $2`, wid, contactID, next)
	return true, err
}

// pageFields keeps the values the host page may set: fields whose key starts with
// FieldPrefix, neither archived nor a member picker, each cleaned as its type requires. Any
// other key or a value that does not fit is skipped, never an error, so one bad attribute
// never keeps a visitor from the chat. A null value is kept: it clears the field.
func pageFields(defs domain.FieldDefs, in map[string]any) map[string]any {
	out := map[string]any{}
	for k, v := range in {
		def, ok := defs[k]
		if !ok || def.Archived || def.Type == domain.FieldUser || !strings.HasPrefix(k, FieldPrefix) {
			continue
		}
		clean, err := domain.CleanFieldValue(def, v, nil)
		if err != nil {
			continue
		}
		out[k] = clean
	}
	return out
}
