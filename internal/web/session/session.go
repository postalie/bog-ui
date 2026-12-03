// Package session authenticates browser logins. The browser keeps the session token in
// localStorage and sends it in a header; the panel stores only the token's hash.
package session

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"maps"
	"net/http"
	"strconv"
	"strings"
	"sync/atomic"
	"time"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"

	"github.com/mhsanaei/3x-ui/v3/internal/database"
	"github.com/mhsanaei/3x-ui/v3/internal/database/model"
	"github.com/mhsanaei/3x-ui/v3/internal/logger"
)

const (
	// HeaderName carries the session token on every request.
	HeaderName = "X-Sid"
	// RotateHeader hands the browser a new token (and ExpiresHeader its idle deadline, unix ms);
	// the browser stores it and drops the old one.
	RotateHeader  = "X-Sid-Rotate"
	ExpiresHeader = "X-Sid-Expires"
	// WebSocketProtocolPrefix carries the token for a WebSocket, which cannot set headers.
	WebSocketProtocolPrefix = "sid."

	rotateEvery = 30 * time.Minute
	// reissueAfter: the old token still arriving this long after a rotation means the
	// response carrying the new one was lost, so another one is handed out.
	reissueAfter = time.Minute
	// touchEvery throttles the idle-deadline write to one per minute per session.
	touchEvery = time.Minute

	apiAuthUserKey  = "api_auth_user"
	loginUserKey    = "session_user"
	loginSessionKey = "session_row"
	// legacyCookieName is the cookie sessions used to live in; it is expired on sight.
	legacyCookieName = "3x-ui"
)

var idleLimit atomic.Int64

type noRotateKey struct{}

// WithoutRotation marks a request whose response headers never reach the browser (an inner
// MCP call): it is authenticated but never handed a new token.
func WithoutRotation(ctx context.Context) context.Context {
	return context.WithValue(ctx, noRotateKey{}, true)
}

func canRotate(c *gin.Context) bool {
	// A WebSocket handshake answers with gorilla's own 101, which drops the gin headers.
	if strings.EqualFold(c.GetHeader("Upgrade"), "websocket") {
		return false
	}
	return c.Request.Context().Value(noRotateKey{}) == nil
}

func init() {
	idleLimit.Store(int64(6 * time.Hour))
}

// SetIdleLimit sets how long a session lives without a request; every request extends it.
func SetIdleLimit(limit time.Duration) {
	if limit > 0 {
		idleLimit.Store(int64(limit))
	}
}

func idle() time.Duration { return time.Duration(idleLimit.Load()) }

func hashToken(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])
}

func newToken() (string, error) {
	var b [32]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(b[:]), nil
}

// TokenFromRequest reads the token from the header, or from the WebSocket subprotocol list.
func TokenFromRequest(c *gin.Context) string {
	if token := strings.TrimSpace(c.GetHeader(HeaderName)); token != "" {
		return token
	}
	for _, field := range c.Request.Header.Values("Sec-WebSocket-Protocol") {
		for _, protocol := range strings.Split(field, ",") {
			if token, ok := strings.CutPrefix(strings.TrimSpace(protocol), WebSocketProtocolPrefix); ok {
				return token
			}
		}
	}
	return ""
}

func announce(c *gin.Context, token string, expiresAt time.Time) {
	c.Header(RotateHeader, token)
	c.Header(ExpiresHeader, strconv.FormatInt(expiresAt.UnixMilli(), 10))
}

func dropLegacyCookie(c *gin.Context) {
	if _, err := c.Request.Cookie(legacyCookieName); err != nil {
		return
	}
	for _, path := range []string{c.GetString("base_path"), "/"} {
		if path == "" {
			continue
		}
		http.SetCookie(c.Writer, &http.Cookie{
			Name: legacyCookieName, Value: "", Path: path, MaxAge: -1, Expires: time.Unix(0, 0),
			HttpOnly: true, Secure: c.Request.TLS != nil, SameSite: http.SameSiteLaxMode,
		})
	}
}

// SetLoginUser starts a session for user and hands its token to the browser in RotateHeader.
func SetLoginUser(c *gin.Context, user *model.User) error {
	if user == nil {
		return nil
	}
	token, err := newToken()
	if err != nil {
		return err
	}
	now := time.Now()
	row := model.WebSession{
		UserId: user.Id, TokenHash: hashToken(token), Epoch: user.LoginEpoch,
		CreatedAt: now.Unix(), RotatedAt: now.Unix(), LastSeenAt: now.Unix(),
		ExpiresAt: now.Add(idle()).Unix(),
	}
	db := database.GetDB()
	// Sessions nobody came back to are swept here, on the rare write that adds one.
	if err := db.Where("expires_at < ?", now.Unix()).Delete(&model.WebSession{}).Error; err != nil {
		logger.Warning("session: sweep expired sessions:", err)
	}
	if err := db.Create(&row).Error; err != nil {
		return err
	}
	c.Set(loginUserKey, user)
	c.Set(loginSessionKey, &row)
	announce(c, token, now.Add(idle()))
	dropLegacyCookie(c)
	return nil
}

func SetAPIAuthUser(c *gin.Context, user *model.User) {
	if user == nil {
		return
	}
	c.Set(apiAuthUserKey, user)
}

// GetLoginUser resolves the request's session, extends it, and rotates its token when due.
func GetLoginUser(c *gin.Context) *model.User {
	if v, ok := c.Get(apiAuthUserKey); ok {
		if u, ok2 := v.(*model.User); ok2 {
			return u
		}
	}
	if v, ok := c.Get(loginUserKey); ok {
		u, _ := v.(*model.User)
		return u
	}
	user := resolve(c)
	c.Set(loginUserKey, user)
	return user
}

func resolve(c *gin.Context) *model.User {
	token := TokenFromRequest(c)
	if token == "" {
		return nil
	}
	db := database.GetDB()
	if db == nil {
		return nil
	}
	now := time.Now()
	hash := hashToken(token)
	var row model.WebSession
	err := db.Where("token_hash = ? OR (prev_hash = ? AND prev_until > ?)", hash, hash, now.Unix()).
		Take(&row).Error
	if err != nil {
		return nil
	}
	if row.ExpiresAt <= now.Unix() {
		db.Delete(&model.WebSession{}, row.Id)
		return nil
	}
	user, err := getUserByID(row.UserId)
	if err != nil || user.LoginEpoch != row.Epoch {
		db.Delete(&model.WebSession{}, row.Id)
		return nil
	}
	c.Set(loginSessionKey, &row)

	expires := now.Add(idle())
	current := row.TokenHash == hash
	rotate := canRotate(c)
	sinceRotation := now.Sub(time.Unix(row.RotatedAt, 0))
	switch {
	case current && row.PrevHash != "":
		// The browser uses the token the last rotation handed out, so the old one ends now.
		update(db, row.Id, hash, map[string]any{
			"prev_hash": "", "prev_until": 0, "last_seen_at": now.Unix(), "expires_at": expires.Unix(),
		})
		c.Header(ExpiresHeader, strconv.FormatInt(expires.UnixMilli(), 10))
		return user
	case current && rotate && sinceRotation >= rotateEvery:
		// The old token stays valid until the new one comes back, never on a timer alone:
		// a response lost on the way must not end the session.
		if next, ok := issueNext(db, row.Id, hash, map[string]any{
			"prev_hash": hash, "prev_until": expires.Unix(),
		}, now, expires); ok {
			announce(c, next, expires)
			return user
		}
	case !current && rotate && sinceRotation >= reissueAfter:
		if next, ok := issueNext(db, row.Id, row.TokenHash, map[string]any{
			"prev_until": expires.Unix(),
		}, now, expires); ok {
			announce(c, next, expires)
			return user
		}
	}
	if now.Sub(time.Unix(row.LastSeenAt, 0)) >= touchEvery {
		update(db, row.Id, row.TokenHash, map[string]any{"last_seen_at": now.Unix(), "expires_at": expires.Unix()})
		c.Header(ExpiresHeader, strconv.FormatInt(expires.UnixMilli(), 10))
	}
	return user
}

// issueNext replaces the row's current token on the condition that it is still the current
// one, so of several parallel requests one wins and the browser never keeps a loser.
func issueNext(db *gorm.DB, id int, currentHash string, extra map[string]any, now, expires time.Time) (string, bool) {
	next, err := newToken()
	if err != nil {
		return "", false
	}
	updates := map[string]any{
		"token_hash": hashToken(next), "rotated_at": now.Unix(),
		"last_seen_at": now.Unix(), "expires_at": expires.Unix(),
	}
	maps.Copy(updates, extra)
	res := db.Model(&model.WebSession{}).Where("id = ? AND token_hash = ?", id, currentHash).Updates(updates)
	return next, res.Error == nil && res.RowsAffected == 1
}

func update(db *gorm.DB, id int, currentHash string, updates map[string]any) {
	if err := db.Model(&model.WebSession{}).Where("id = ? AND token_hash = ?", id, currentHash).
		Updates(updates).Error; err != nil {
		logger.Warning("session: update session:", err)
	}
}

func IsLogin(c *gin.Context) bool {
	return GetLoginUser(c) != nil
}

func getUserByID(id int) (*model.User, error) {
	db := database.GetDB()
	if db == nil {
		return nil, http.ErrServerClosed
	}
	user := &model.User{}
	if err := db.Model(model.User{}).Where("id = ?", id).First(user).Error; err != nil {
		return nil, err
	}
	return user, nil
}

// ClearSession ends the request's session on the server; the browser forgets its token.
func ClearSession(c *gin.Context) error {
	dropLegacyCookie(c)
	token := TokenFromRequest(c)
	if token == "" {
		return nil
	}
	hash := hashToken(token)
	c.Set(loginUserKey, (*model.User)(nil))
	return database.GetDB().
		Where("token_hash = ? OR prev_hash = ?", hash, hash).
		Delete(&model.WebSession{}).Error
}

// EndUserSessions deletes every login of a user, after a credential change.
func EndUserSessions(userId int) error {
	return database.GetDB().Where("user_id = ?", userId).Delete(&model.WebSession{}).Error
}
