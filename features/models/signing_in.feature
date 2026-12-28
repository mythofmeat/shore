Feature: Signing in to Claude and agy accounts
  Two providers run on accounts instead of API keys: claude_agent on Claude
  accounts, and agy on Google accounts. A login is an account that the user has
  signed in to, kept under a name. The sign-in page of Claude or Google gives a
  code, which the user pastes into Shore.

  Background:
    Given the user has the providers "claude_agent" and "agy"

  Rule: A login is added by signing in on the page of Claude or Google

    Scenario Outline: Adding a login starts with a page to sign in on
      When the user runs "shore provider auth add <provider>"
      Then the command prints the address of <company>'s sign-in page and asks for <wanted>
      And no new login is listed yet

      Examples:
        | provider     | company | wanted                                                 |
        | claude_agent | Claude  | the code that it gives                                 |
        | agy          | Google  | the code that it gives, or the address that it ends at |

    Scenario Outline: A new login goes by the name it is given, or else by its email address
      Given <provider> uses the login "work"
      When the user adds a login <named> and signs in to it as garden@example.com
      Then it is listed as <listed>
      And <provider> still uses "work"

      Examples:
        | provider     | named            | listed             |
        | claude_agent | called "private" | "private"          |
        | claude_agent | without a name   | garden@example.com |
        | agy          | called "private" | "private"          |
        | agy          | without a name   | garden@example.com |

    Scenario Outline: A login name that is taken or can't be one is refused
      Given <provider> has the login "work", signed in as garden@example.com
      When the user runs "shore provider auth add <provider> <name>"
      Then Shore refuses because <reason>

      Examples:
        | provider     | name               | reason                                                 |
        | claude_agent | WORK               | there is a login "work" already                        |
        | claude_agent | subscription       | the Claude login of the daemon's own user is called so |
        | agy          | garden@example.com | that is the address of "work"                          |
        | agy          | work/garden        | a name can't have a slash in it                        |

    Scenario Outline: An account that is a login already isn't added again
      Given <provider> has the login "work", signed in as garden@example.com
      When the user adds a login and signs in to it as garden@example.com
      Then Shore refuses because that account is the login "work"
      And nothing changes

      Examples:
        | provider     |
        | claude_agent |
        | agy          |

    Scenario: agy keeps its sign-in in the computer's keyring
      Given agy keeps its sign-in in the keyring of the daemon's computer, and not in a file
      When the user signs in with "shore provider auth add agy"
      Then agy is signed in, but has no login to choose or remove
      And the user is told that the keyring holds one account at a time

  Rule: A sign-in needs the whole code, and adds nothing until the code is accepted

    Scenario: The user pastes the address that has the code in it
      Given a sign-in to claude_agent is waiting for its code
      When the user pastes the address that Claude's page sent them on to
      Then Shore takes the code from the address and finishes the sign-in with it

    Scenario Outline: A code that can't be the right one leaves the sign-in waiting
      Given a sign-in to <provider> is waiting for its code
      When the user pastes <pasted>
      Then Shore refuses because <reason>
      And the sign-in is still waiting for its code

      Examples:
        | provider     | pasted                                 | reason                              |
        | claude_agent | only the part of the code before the # | the code isn't whole                |
        | claude_agent | the code from an earlier sign-in       | the code belongs to another sign-in |
        | agy          | a code with a space in it              | a code has no spaces                |

    Scenario Outline: A code that is turned down ends the sign-in
      Given a sign-in to <provider> is waiting for its code
      When <program> turns down the code that the user pastes
      Then the user is told why, and that the sign-in has to be started again
      And no login is added

      Examples:
        | provider     | program |
        | claude_agent | Claude  |
        | agy          | agy     |

  Rule: A sign-in waits 15 minutes for its code, and leaves nothing behind when it is given up

    Scenario: No code is pasted within 15 minutes
      Given a sign-in was started 15 minutes ago, and no code has been pasted
      When the user pastes the code
      Then Shore refuses because no sign-in is waiting any more, and says how to start again
      And no login is added

    Scenario: The same sign-in is started again while it waits
      Given a sign-in for a new login "private" is waiting for its code
      When the user runs "shore provider auth add claude_agent private"
      Then the sign-in that was waiting goes on, with the same address

    Scenario: A fifth sign-in is refused while four are waiting
      Given four sign-ins are waiting for their codes
      When the user starts a sign-in for another login
      Then Shore refuses because one of the four has to be finished or called off first

    Scenario: The user calls a sign-in off
      Given "shore provider auth add claude_agent" is asking for the code
      When the user presses Enter without pasting one
      Then the command fails and says that the sign-in is cancelled
      And nothing changes

    Scenario Outline: A sign-in that gets no address within 30 seconds is given up
      Given the user has started a sign-in to <provider>
      When <program> has given no address to sign in at for 30 seconds
      Then the sign-in is given up, and the user is told so

      Examples:
        | provider     | program     |
        | claude_agent | Claude Code |
        | agy          | agy         |

  Rule: Signing in again with the same account keeps the login and its name

    Scenario Outline: A login is signed in again
      Given <state>
      When the user runs "shore provider auth login <provider> work" and signs in
      Then the login is signed in again, and is still called "work"

      Examples:
        | provider     | state                                                                |
        | claude_agent | the login "work" of claude_agent is signed out                       |
        | claude_agent | the config has a login "work" for claude_agent, whose folder is gone |
        | agy          | the login "work" of agy is signed out                                |

    Scenario Outline: The user doesn't say which login to sign in again
      Given <provider> has the logins "work" and "private", and uses "private"
      When the user runs "shore provider auth login <provider>"
      Then <outcome>

      Examples:
        | provider     | outcome                                                          |
        | claude_agent | Shore refuses because it has to be told which login              |
        | agy          | the command prints the address of a page to sign "private" in on |

    Scenario Outline: A login can't be signed in as another account
      Given the login "work" of <provider> belongs to garden@example.com
      When the user signs "work" in again, but as roof@example.com
      Then Shore refuses because "work" belongs to garden@example.com
      And nothing changes

      Examples:
        | provider     |
        | claude_agent |
        | agy          |

    Scenario: Adding an agy account whose login is signed out signs that login in
      Given the login "work" of agy belongs to garden@example.com, and is signed out
      When the user adds a login and signs in to it as garden@example.com
      Then "work" is signed in again, and no other login is added
