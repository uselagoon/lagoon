package main

import (
	"fmt"
	"os"

	"github.com/golang-jwt/jwt"
)

func main() {
	user := os.Getenv("JWTUSER")
	token := jwt.NewWithClaims(jwt.SigningMethodHS256, jwt.MapClaims{
		"role": "admin", "iss": user, "aud": os.Getenv("JWTAUDIENCE"), "sub": user,
	})
	signed, err := token.SignedString([]byte(os.Getenv("JWTSECRET")))
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	fmt.Println(signed)
}
