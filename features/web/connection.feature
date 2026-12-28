Feature: Signing in to the web client and staying connected
  Shore is protected by one password. A browser that has signed in stays signed
  in while it is used. An open web client keeps a connection to the daemon, and
  brings it back by itself whenever it is lost.

  Rule: A browser signs in with the password, or with a link from a browser that is signed in

    Scenario: The first browser chooses the password
      Given Shore has no password yet
      When the user opens the web client
      Then the user is asked to choose a password and to type it twice
      And the browser is signed in with it

    Scenario: A wrong password on the sign-in page
      When the user signs in with a wrong password
      Then the user is told that it isn't right, and can try again

    Scenario: A sign-in link lets a browser in
      Given the user has made a sign-in code in a browser that is signed in
      When the user opens its link in another browser
      Then that browser is signed in without the password
      And the code is gone from its address bar

    Scenario: A sign-in link that is used up
      Given a sign-in link that was used before
      When the user opens it in another browser
      Then the user is told that the link has expired or was used already
      And the user can sign in with the password instead

    Scenario: The user signs out
      When the user signs out in the settings
      Then the web client shows the sign-in page
      And opening Shore in this browser again takes the password or a new link

    Scenario: Signing out fails
      Given the daemon doesn't answer
      When the user signs out in the settings
      Then the user is told that it failed, and the web client stays as it is

  Rule: A lost connection comes back without the user

    Background:
      Given the web client is open on ada's thread "Garden"

    Scenario: The daemon restarts under an open web client
      When the daemon restarts
      Then the web client says that it is reconnecting
      And once the daemon is back it is connected again, with "Garden" still open

    Scenario: Shore stays out of reach
      Given the web client has lost its connection to Shore
      When the daemon doesn't come back
      Then the web client tries again after half a second, and waits twice as long after each try
      And it never waits longer than 10 seconds
      And the user can make it try at once

    Scenario: The computer wakes up
      Given the computer has been asleep for more than 90 seconds
      When it wakes up
      Then the web client connects again at once, before it sends anything

    Scenario: A quick connection is not mentioned
      When the user reloads the web client
      Then it says that it is connecting only if that takes longer than a second

  Rule: The user learns what became of a request that the connection was lost on

    Scenario Outline: The web client is back and asks what happened to a request
      Given the connection was lost before the daemon answered a request that changes something
      When the web client is connected again and the daemon says that <outcome>
      Then <what>

      Examples:
        | outcome                        | what                                          |
        | the request was carried out    | nothing more is said about it                 |
        | the request failed             | the user is told why                          |
        | it is still working on it      | the thread says so, with a way to the details |
        | it doesn't know if it finished | the thread says so, with a way to the details |

  Rule: A page from before an update asks to be reloaded

    Scenario: Shore was updated while the web client was open
      Given the web client is open
      When the daemon comes back in a version that the open page doesn't fit
      Then the user is told that Shore was updated, and is offered to reload the page

  Rule: Every page says so while Shore is stopped

    Scenario: The banner while Shore is stopped
      Given Shore is stopped
      When the user opens any page of the web client
      Then it says that Shore is paused, and since when
      And it says that there are no model calls and no reminders until the user resumes
      And the user can resume Shore there

    Scenario: Shore is stopped from somewhere else
      Given the web client is open
      When the user stops Shore from the command line
      Then the web client says so without a reload

  Rule: Each tab is on its own

    Scenario: Two tabs show two threads
      Given the web client is open on "Garden" in two tabs
      When the user opens "Roof" in one of them
      Then the other still shows "Garden"

  Rule: Shore can be installed from the browser as an app

    Scenario: The user installs Shore
      When the user installs Shore from the browser's menu
      Then Shore opens in a window of its own, without the browser's address bar
