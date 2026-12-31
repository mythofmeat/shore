Feature: Signing in
  One password protects a daemon, and every browser and every command line signs
  in to it. A sign-in is remembered, so the password is asked for only once on
  each of them. A signed-in browser or command line can also make a link that
  signs in another browser without the password.

  Rule: Whoever comes first chooses the password

    Scenario: A daemon without a password
      Given the daemon has no password yet
      When the first visitor chooses a password of 8 characters or more
      Then it is the daemon's password from then on
      And nobody can choose one again without giving it

    Scenario: The password is too short
      Given the daemon has no password yet
      When a visitor chooses "seven77"
      Then Shore refuses because a password has at least 8 characters

    Scenario: The first password is chosen on the command line
      Given the daemon has no password yet
      When the user runs "shore sign-in" on a terminal
      Then the command says that it is about to set the password, and asks for it twice
      And nothing changes if the two aren't the same

    Scenario: The password was forgotten
      Given the user can reach the daemon's data folder
      When they delete the file "password" in it
      Then the next visitor can choose a new password, without a restart

    Scenario: Changing the password takes the current one
      Given a browser and a command line are signed in
      When the user changes the password, giving the current one
      Then the old password no longer works
      And the browser and the command line stay signed in

  Rule: Wrong passwords are counted for each address

    Scenario: Someone guesses
      Given 60 wrong passwords have come from one address within a minute
      When someone at that address gives the right password
      Then Shore refuses it, until a minute after the first wrong one
      And the right password from another address is taken

    Scenario: The right password clears the count
      Given a user mistyped the password a few times
      When they sign in with the right one
      Then their earlier mistakes no longer count

    Scenario Outline: Everything that takes the password shares the count
      Given 60 wrong passwords have come from one address within a minute
      When someone at that address tries to <do>
      Then Shore refuses because there were too many attempts

      Examples:
        | do                            |
        | sign in with a browser        |
        | sign in with the command line |
        | change the password           |

  Rule: A sign-in link signs in one browser, once, for a short time

    Scenario: A link is made on the command line
      Given the command line is signed in
      When the user runs "shore devices link"
      Then it prints a link that signs in the browser that opens it, without the password

    Scenario Outline: A link that no longer works
      Given a sign-in link that <state>
      When a browser opens it
      Then Shore refuses because the link has expired or was used

      Examples:
        | state                          |
        | has signed in a browser        |
        | is more than 5 minutes old     |
        | is older than the newest eight |

  Rule: A browser stays signed in for as long as it is used

    Scenario: A browser that is used now and then
      Given "daemon.web.session_lifetime" is 30 days
      When the user opens the web client in that browser every few weeks
      Then the browser stays signed in

    Scenario: A browser that isn't used
      Given "daemon.web.session_lifetime" is 30 days
      When 30 days have gone by without the web client being open in that browser
      Then the browser has to sign in again

    Scenario Outline: The daemon gets another address
      Given a browser is signed in, and "daemon.web.public_origin" is <setting>
      When the daemon starts with another <change>
      Then the browser <outcome>

      Examples:
        | setting | change                     | outcome              |
        | not set | address to listen on       | has to sign in again |
        | set     | "daemon.web.public_origin" | has to sign in again |
        | set     | address to listen on       | is still signed in   |

  Rule: The command line signs in as a device of its own

    Scenario: Signing in
      When the user runs "shore sign-in http://my-server:7340" and types the password
      Then the command line is signed in, under the name of this computer
      And it stays signed in until it is signed out
      And the sign-in is saved in a file that only the user can read

    Scenario: A script signs in
      When a script runs "shore sign-in --stdin --name backup" with the password as its input
      Then it is signed in under the name "backup"

    Scenario: Two daemons
      Given the user has signed in to a daemon at "http://my-server:7340"
      When the user signs in to another daemon
      Then both sign-ins are kept, each for its own address

    Scenario: A command without a sign-in
      Given the command line isn't signed in
      When the user runs "shore status"
      Then the command fails and says how to sign in
      And nothing is sent to the daemon
