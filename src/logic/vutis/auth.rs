use crate::models::AuthMethod;
use crate::models::LoginCredentials;
use crate::models::OAuth2Credentials;
use crate::models::Error;



pub struct Authenticator {
    creds: AuthMethod,
    status: bool,
}

impl Authenticator {
    pub fn new(creds: AuthMethod) -> Self {
        Authenticator {
            creds,
            status: false,
        }
    }
    pub fn attempt_login(&self, store_in_secrets:bool) -> Result<(), String> {
        //attempt login using self.creds
        //if auth ok
            if store_in_secrets {
                let r = self.extract_secrets();
                //further to do:write client creds to secrets DO NOT IMPLEMENT YET
            }
            Ok(())
        
    }
    fn extract_secrets(&self) -> Result<(), String> {
        //extract secrets from self.creds as LoginCredentials
        //login in web, create session, create api, extract secrets
        //if extraction fails
            //call warning
            //proceed with login
        //else
            //return secrets
        Ok(())
    }
    pub fn attempt_login_with_secrets(&self) -> Result<(), String> {
        //attempt login using secrets
        //if auth ok
            Ok(())
        //else
            //call error
            //also call for login from ui
    }
        
}

impl LoginCredentials{
    fn get() -> Self {
        //ask ui to get username and password
        //store them in self
        LoginCredentials {
            username: "".to_string(),
            password: "".to_string(),
        }
    }
}
impl OAuth2Credentials{
    fn get() -> Self {
        //ask ui to get client id and client secret
        //store them in self
        OAuth2Credentials {
            client_id: "".to_string(),
            client_secret: "".to_string(),
        }
    }
}