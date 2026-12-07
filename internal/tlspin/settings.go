package tlspin

type ApplyError struct {
	Phase string
	Err   error
}

func (e *ApplyError) Error() string { return e.Err.Error() }
func (e *ApplyError) Unwrap() error { return e.Err }

type Binding struct {
	Certificate PublicCertificate `json:"certificate"`
	Mode        string            `json:"mode"`
	Address     string            `json:"address"`
	Port        int               `json:"port"`
	SNI         string            `json:"sni"`
	AppliedAt   int64             `json:"appliedAt"`
	Status      string            `json:"status"`
}

type PinningRequest struct {
	Revision string `json:"revision"`
	Mode     string `json:"mode"`
	Address  string `json:"address"`
	Port     int    `json:"port"`
	SNI      string `json:"sni"`
	Name     string `json:"name"`
	Days     int    `json:"days"`
	Renew    bool   `json:"renew"`
}

type PinningState struct {
	InboundID   int                `json:"inboundId"`
	NodeID      int                `json:"nodeId"`
	Tag         string             `json:"tag"`
	Revision    string             `json:"revision"`
	Mode        string             `json:"mode"`
	Address     string             `json:"address"`
	Port        int                `json:"port"`
	SNI         string             `json:"sni"`
	Name        string             `json:"name"`
	Days        int                `json:"days"`
	Certificate *PublicCertificate `json:"certificate,omitempty"`
	Conflicts   []string           `json:"conflicts"`
	Status      string             `json:"status"`
}
